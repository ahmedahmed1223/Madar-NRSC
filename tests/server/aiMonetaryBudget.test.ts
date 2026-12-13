import { randomUUID } from 'node:crypto';
import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createAiBudget } from '../../src/server/aiBudget';
import { prepareCopilotAccounting } from '../../src/server/aiCopilotAccounting';
import { readAiMonetaryBudget, reserveAiMonetaryBudget, settleAiMonetaryBudget } from '../../src/server/aiMonetaryBudget';
import { aiAttemptCostCeiling, parseAiTextTariffs } from '../../src/server/aiUsagePricing';
import { createTestServer, loginAgent } from '../helpers';

const bound = { provider: 'openai', modelId: 'fixture-model', currency: 'USD', priceRef: 'fixture-v1',
  pricedAt: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
  inputPerMillion: '2', outputPerMillion: '8', maxChargePerAttempt: '0.40' };
const identity = { actorId: 'test-producer', stationId: null, departmentId: null, feature: 'IDEAS',
  provider: 'openai', modelId: 'fixture-model' } as const;

const postgresUrl = process.env.POSTGRES_TEST_URL;
for (const engine of ['sqlite', 'postgresql'] as const) {
  it.skipIf(engine === 'postgresql' && !postgresUrl)(`holds overlapping monetary caps and settles a known charge once on ${engine}`, async () => {
    if (engine === 'postgresql') {
      const url = new URL(postgresUrl!);
      expect(['postgres:', 'postgresql:']).toContain(url.protocol);
      expect(['127.0.0.1', 'localhost']).toContain(url.hostname);
      expect(['madar_ci', 'madar_compatibility']).toContain(url.username);
      expect(url.pathname).toBe('/' + url.username);
      expect(url.search + url.hash).toBe('');
    }
    const server = await createTestServer({ DATABASE_ENGINE: engine });
    try {
      const limits = { USD: { daily: '0.50', monthly: '0.60' } };
      const tariffs = parseAiTextTariffs(JSON.stringify([bound]));
      const quota = createAiBudget(server.db, { dailyRequests: 10, roleLimits: {}, scopedRequestLimits: {},
        requireKnownAttemptCost: false, monetaryBudgets: limits });
      const open = (requestKey = Date.now() + '.' + randomUUID()) => {
        const accounting = prepareCopilotAccounting(server.db, identity, tariffs, limits);
        const result = quota.take(identity.actorId, 'PRODUCER', {
          requestKey, recordAdmission: accounting.reserve, reserveMonetary: accounting.reserveMonetary,
        });
        return { accounting, result, requestKey };
      };
      const failedAdmission = prepareCopilotAccounting(server.db, identity, tariffs, limits);
      expect(quota.take(identity.actorId, 'PRODUCER', { reserveMonetary: failedAdmission.reserveMonetary, recordAdmission: () => {
        failedAdmission.reserve();
        throw new Error('synthetic write rollback');
      } })).toMatchObject({ allowed: false, budget: { blocked: 'unverified-ledger' } });

      const pending = open();
      expect(pending.result.allowed).toBe(true);
      expect(open(pending.requestKey).result.denial).toBe('request-repeated');
      expect(open().result.denial).toBe('monetary-exhausted');
      expect(readAiMonetaryBudget(server.db, limits)).toMatchObject({ status: 'available', budgets: [
        { currency: 'USD', period: 'daily', held: '0.4', spent: '0', remaining: '0.1' },
        { currency: 'USD', period: 'monthly', held: '0.4', spent: '0', remaining: '0.2' },
      ] });

      pending.accounting.observe({ usage: {}, cost: { kind: 'actual', amount: '0.05', currency: 'USD' } });
      await Promise.all([pending.accounting.finish({ success: true, empty: false }),
        pending.accounting.finish({ success: true, empty: false })]);
      const second = open();
      expect(second.result.allowed).toBe(true);
      expect(second.result.budget.remaining).toBe(8);
      second.accounting.observe({ usage: { input: 10, output: 10 }, cost: { kind: 'unknown' } });
      await second.accounting.finish({ success: true, empty: false });
      expect(readAiMonetaryBudget(server.db, limits)).toMatchObject({ status: 'available', budgets: [
        { spent: '0.05', held: '0', unresolved: '0.4', remaining: '0.05' },
        { spent: '0.05', held: '0', unresolved: '0.4', remaining: '0.15' },
      ] });
      expect(open().result.denial).toBe('monetary-exhausted');
    } finally {
      server.close();
      if (engine === 'postgresql') {
        const schema = server.config.database.postgresSchema;
        expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
        const client = new Client({ connectionString: postgresUrl! });
        await client.connect();
        try { await client.query(`DROP SCHEMA "${schema}" CASCADE`); }
        finally { await client.end(); }
      }
    }
  });
}

it('denies missing tariff ceilings without using request quota, and freezes spend after a ceiling breach', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const limits = { USD: { daily: '10' } };
    const quota = createAiBudget(server.db, { dailyRequests: 2, roleLimits: {}, scopedRequestLimits: {},
      requireKnownAttemptCost: true, monetaryBudgets: limits });
    const open = (tariffs: ReturnType<typeof parseAiTextTariffs>) => {
      const accounting = prepareCopilotAccounting(server.db, identity, tariffs, limits);
      const result = quota.take(identity.actorId, 'PRODUCER', {
        recordAdmission: accounting.reserve, reserveMonetary: accounting.reserveMonetary,
      });
      return { accounting, result };
    };
    expect(open([]).result).toMatchObject({ allowed: false, budget: { blocked: 'unverified-cost' } });
    const tariffs = parseAiTextTariffs(JSON.stringify([bound]));
    const first = open(tariffs);
    expect(first.result).toMatchObject({ allowed: true, budget: { remaining: 1 } });
    first.accounting.observe({ usage: {}, cost: { kind: 'actual', amount: '0.41', currency: 'USD' } });
    await first.accounting.finish({ success: true, empty: false });
    expect(readAiMonetaryBudget(server.db, limits)).toMatchObject({ status: 'available', budgets: [
      { blocked: true, spent: '0.41', held: '0', remaining: '0' },
    ] });
    expect(open(tariffs).result).toMatchObject({ allowed: false, budget: { blocked: 'unverified-cost' } });
    const nextMonth = new Date();
    nextMonth.setUTCDate(1);
    nextMonth.setUTCMonth(nextMonth.getUTCMonth() + 1);
    const at = nextMonth.getTime();
    const sameTariff = { ...aiAttemptCostCeiling(tariffs[0], at)!, at };
    expect(() => server.db.transaction(() => reserveAiMonetaryBudget(server.db, limits, sameTariff, at)))
      .toThrow('unverified-cost');
  } finally { server.close(); }
});

it('keeps funds reserved in January when the day changes, and excludes January settlements from February', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const limits = { USD: { daily: '0.5', monthly: '0.6' } };
    const [tariff] = parseAiTextTariffs(JSON.stringify([bound]));
    const makePin = (day: string) => {
      const at = Date.parse(day + 'T12:00:00Z');
      return { ...aiAttemptCostCeiling(tariff, at)!, at };
    };
    const jan29 = makePin('2026-01-29');
    const jan30 = makePin('2026-01-30');
    const feb01 = makePin('2026-02-01');
    const reserve = (pin: typeof jan29) =>
      server.db.transaction(() => reserveAiMonetaryBudget(server.db, limits, pin, pin.at));
    reserve(jan29);
    expect(readAiMonetaryBudget(server.db, limits, jan30.at)).toMatchObject({ status: 'available', budgets: [
      { held: '0', remaining: '0.5', resetsAt: '2026-01-31T00:00:00.000Z' },
      { held: '0.4', remaining: '0.2', resetsAt: '2026-02-01T00:00:00.000Z' },
    ] });
    expect(() => reserve(jan30)).toThrow('monetary-exhausted');
    reserve(feb01);
    server.db.transaction(() => settleAiMonetaryBudget(server.db, jan29, { kind: 'actual', amount: '0.25', currency: 'USD' }));
    expect(readAiMonetaryBudget(server.db, limits, feb01.at)).toMatchObject({ status: 'available', budgets: [
      { held: '0.4', spent: '0', remaining: '0.1', resetsAt: '2026-02-02T00:00:00.000Z' },
      { held: '0.4', spent: '0', remaining: '0.2', resetsAt: '2026-03-01T00:00:00.000Z' },
    ] });
  } finally { server.close(); }
});

it('applies an in-program cash cap across sessions before reaching the provider', async () => {
  const server = await createTestServer({ OPENROUTER_API_KEY: 'synthetic-only', OPENROUTER_MODEL: 'fixture/model' });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const settingsPath = '/api/v1/admin/ai/service-settings';
    const headers = { 'X-NRCS-Client': 'web' };
    const limits = { USD: { daily: '0.50', monthly: '0.60' } };
    const preview = await admin.get(settingsPath).expect(200);
    const values = { ...preview.body.data.values, defaultProvider: 'openrouter', monetaryBudgets: limits, meteringEnabled: false, reportsEnabled: false };
    const save = (expectedVersion: string, textTariffs: unknown[]) =>
      admin.put(settingsPath).set(headers).send({ expectedVersion, values: { ...values, textTariffs } }).expect(200);
    const payload = { mode: 'IDEAS', content: 'موضوع تجريبي' };
    const fetch = vi.fn(async () => {
      expect(readAiMonetaryBudget(server.db, limits)).toMatchObject({ status: 'available', budgets: [
        { held: '0.4', spent: '0' }, { held: '0.4', spent: '0' },
      ] });
      return Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }] });
    });
    vi.stubGlobal('fetch', fetch);
    await save(preview.body.data.version, []);
    const withoutTariff = await producer.post('/api/v1/ai/copilot').set(headers).send(payload).expect(503);
    expect(withoutTariff.body.code).toBe('AI_COST_UNVERIFIED');
    expect(fetch).not.toHaveBeenCalled();
    const current = await admin.get(settingsPath).expect(200);
    await save(current.body.data.version, [{ ...bound, provider: 'openrouter', modelId: 'fixture/model' }]);
    const replies = await Promise.all([producer, editor].map(agent =>
      agent.post('/api/v1/ai/copilot').set(headers).set('Idempotency-Key', Date.now() + '.' + randomUUID()).send(payload)));
    expect(replies.map(reply => reply.status).sort()).toEqual([200, 429]);
    expect(replies.find(reply => reply.status === 429)?.body.code).toBe('AI_MONETARY_BUDGET');
    expect(fetch).toHaveBeenCalledOnce();
    const state = await admin.get(settingsPath).expect(200);
    expect(state.body.data.spend).toMatchObject({ status: 'available', budgets: [
      { held: '0', unresolved: '0.4', remaining: '0.1' },
      { held: '0', unresolved: '0.4', remaining: '0.2' },
    ] });
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('releases monetary hold cleanly when an attempt fails before provider dispatch', async () => {
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  try {
    const limits = { USD: { daily: '0.50', monthly: '0.60' } };
    const tariffs = parseAiTextTariffs(JSON.stringify([bound]));
    const quota = createAiBudget(server.db, { dailyRequests: 10, roleLimits: {}, scopedRequestLimits: {},
      requireKnownAttemptCost: false, monetaryBudgets: limits });
    const accounting = prepareCopilotAccounting(server.db, identity, tariffs, limits);
    const taken = quota.take(identity.actorId, 'PRODUCER', {
      requestKey: Date.now() + '.' + randomUUID(),
      recordAdmission: accounting.reserve,
      reserveMonetary: accounting.reserveMonetary,
    });
    expect(taken.allowed).toBe(true);
    expect(readAiMonetaryBudget(server.db, limits)).toMatchObject({ status: 'available', budgets: [
      { period: 'daily', held: '0.4', spent: '0', unresolved: '0', remaining: '0.1' },
      { period: 'monthly', held: '0.4', spent: '0', unresolved: '0', remaining: '0.2' },
    ] });

    await accounting.finish({ success: false, error: new Error('pre-dispatch gate denied') });
    expect(readAiMonetaryBudget(server.db, limits)).toMatchObject({ status: 'available', budgets: [
      { period: 'daily', held: '0', spent: '0', unresolved: '0', remaining: '0.5' },
      { period: 'monthly', held: '0', spent: '0', unresolved: '0', remaining: '0.6' },
    ] });
  } finally {
    server.close();
  }
});
