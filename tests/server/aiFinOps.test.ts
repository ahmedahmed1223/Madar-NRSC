import { expect, it } from 'vitest';
import { readAiFinOps } from '../../src/server/aiFinOps';
import type { AiUsageAttempt } from '../../src/server/aiUsageRollup';
import type { NewsroomDatabase } from '../../src/server/db';
import { aiFinOpsPolicySchema } from '../../src/shared/aiFinOps';
import { reserveAiMonetaryBudget, settleAiMonetaryBudget } from '../../src/server/aiMonetaryBudget';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { createTestServer, loginAgent } from '../helpers';

const limits = { USD: { monthly: '10' } };
const rule = { retentionDays: null, alertThresholds: [30, 50, 100] };
const settingsPath = '/api/v1/admin/ai/service-settings';
const headers = { 'X-NRCS-Client': 'web' };

async function recordCost(db: NewsroomDatabase, id: string, at: number, cost?: AiUsageAttempt['cost']) {
  const attempt = { actorId: 'usr-2', stationId: null, departmentId: null, provider: 'openai', modelId: 'fixture',
    feature: 'IDEAS', requestId: 'req-' + id, attemptId: id, at, outcome: 'unknown', usage: {}, cost: { kind: 'unknown' } } as const;
  const fence = db.transaction(() => db.reserveAiUsageAttempt(attempt));
  if (cost) expect(await db.settleAiUsageAttempt(fence, attempt, {
    outcome: 'success', classification: 'completed', usage: {}, cost,
  })).toBe(true);
}

it('accepts only positive precise decimal strings for an optional monthly USD goal', () => {
  for (const monthlyEstimateUsd of [0, 12, '0', '0.00', '-1', '1e3', '1.0000000000001', '']) {
    expect(aiFinOpsPolicySchema.safeParse({ ...rule, monthlyEstimateUsd }).success).toBe(false);
  }
  const valid = { ...rule, monthlyEstimateUsd: '0.000000000001', providerManagedWebSearch: true };
  expect(aiFinOpsPolicySchema.parse(valid)).toEqual(valid);
});

it('uses recorded actual and estimated USD in the UTC month and flags unpriced attempts and incomplete coverage', async () => {
  const server = await createTestServer();
  try {
    const { db } = server;
    const at = Date.parse('2026-12-01T00:00:00.000Z');
    const next = '2027-01-01T00:00:00.000Z';
    const policy = { ...rule, monthlyEstimateUsd: '1' };
    const actual = { kind: 'actual', currency: 'USD', amount: '0.299999999999' } as const;
    await recordCost(db, 'before', at - 1, actual);
    await recordCost(db, 'start', at, actual);
    await recordCost(db, 'estimate', at + 1, { kind: 'estimated', currency: 'USD', amount: '0.000000000001',
      priceRef: 'fixture', pricedAt: at });
    await recordCost(db, 'pending', at + 1);
    await recordCost(db, 'unknown', at + 1, { kind: 'unknown' });
    await recordCost(db, 'foreign', at + 1, { ...actual, currency: 'EUR' });
    await recordCost(db, 'future', at + 2, actual);
    const read = () => readAiFinOps(db, policy, {}, 90, at + 1);
    expect(read()).toMatchObject({
      monthlyEstimate: { target: '1', known: '0.3', unknown: 3, resetsAt: next },
      alerts: [{ source: 'monthly-estimate', used: '0.3', threshold: 30 }], forecasts: [],
    });
    expect(read().monthlyEstimate?.incomplete).toBeFalsy();
    expect(readAiFinOps(db, policy, {}, 90, Date.parse(next)).monthlyEstimate).toMatchObject({ known: '0', unknown: 0 });
    db.setMeta('ai_usage_retention_floor', String(at + 1));
    expect(read().monthlyEstimate).toMatchObject({ incomplete: true, known: '0.3' });
  } finally { server.close(); }
});

it('sends private monthly goal alerts without any enforced limit or configured threshold and deduplicates 100%', async () => {
  const server = await createTestServer();
  try {
    const { db } = server;
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const current = (await admin.get(settingsPath).expect(200)).body.data;
    const finOps = { retentionDays: null, alertThresholds: [], monthlyEstimateUsd: '1' };
    const saved = (await admin.put(settingsPath).set(headers).send({ expectedVersion: current.version, values: {
      ...current.values, meteringEnabled: true, monetaryBudgets: {}, finOps,
    } }).expect(200)).body.data;
    expect(saved.finOps.monthlyEstimate).toMatchObject({ target: '1', known: '0', unknown: 0 });
    expect(saved.values.monetaryBudgets).toEqual({});
    const now = Date.parse('2026-10-12T00:00:00.000Z');
    await recordCost(db, 'known', now, { kind: 'actual', currency: 'USD', amount: '1' });
    const poll = () => runScheduledWrites(db, { job: 'aiBudgetAlerts', now });
    expect(await poll()).toBeGreaterThan(0);
    expect(await poll()).toBe(0);
    await admin.put(settingsPath).set(headers).send({ expectedVersion: saved.version, values: {
      ...saved.values, finOps: { ...finOps, alertThresholds: [75, 100] },
    } }).expect(200);
    expect(await poll()).toBeGreaterThan(0);
    expect(await poll()).toBe(0);
    const alerts = db.listCollection('notifications').map(row => row.d).filter(row => row.type === 'AI_BUDGET_ALERT');
    const privateAlerts = alerts.filter(row => row.userId === 'usr-1');
    expect(privateAlerts).toHaveLength(2);
    expect(privateAlerts.every(row => row.inAppOnly && row.title.includes('التقديري'))).toBe(true);
    expect(alerts.some(row => row.userId === 'usr-2')).toBe(false);
    expect(JSON.stringify(alerts)).not.toMatch(/USD|fixture/);
  } finally { server.close(); }
});

it('does not count holds towards a monthly goal or repeat the same threshold for matching enforced and soft targets', async () => {
  const server = await createTestServer();
  try {
    const { db } = server;
    const at = Date.parse('2026-11-25T00:00:00.000Z');
    const pin = { provider: 'openai', modelId: 'fixture', maximum: '5', currency: 'USD',
      priceRef: 'synthetic', pricedAt: at - 1, at } as const;
    db.transaction(() => reserveAiMonetaryBudget(db, limits, pin, at));
    const read = (monthlyEstimateUsd: string) => readAiFinOps(db,
      { ...rule, alertThresholds: [50], monthlyEstimateUsd }, limits, 90, at);
    const before = read('10.00');
    expect(before.monthlyEstimate?.known).toBe('0');
    expect(before.alerts).toMatchObject([{ threshold: 50, used: '5' }]);
    await recordCost(db, 'known', at, { kind: 'actual', currency: 'USD', amount: '5' });
    expect(read('10.00').alerts).toEqual(before.alerts);
    expect(read('8').alerts).toMatchObject([before.alerts[0], { source: 'monthly-estimate', threshold: 50 }]);
  } finally { server.close(); }
});

it('reports stable budget alerts and extrapolates only after enough recorded, settled spending', async () => {
  const server = await createTestServer();
  try {
    const at = Date.parse('2026-02-01T00:00:00.000Z');
    const pin = { provider: 'openai', modelId: 'fixture', maximum: '2', currency: 'USD',
      priceRef: 'synthetic', pricedAt: at - 1, at } as const;
    const reserve = (start: number) => {
      const current = { ...pin, at: start };
      server.db.transaction(() => reserveAiMonetaryBudget(server.db, limits, current, start));
      return current;
    };
    const settle = (current: typeof pin) => server.db.transaction(() =>
      settleAiMonetaryBudget(server.db, current, { kind: 'actual', currency: 'USD', amount: '1' }));
    settle(reserve(at));
    settle(reserve(at));
    const pending = reserve(at);
    const before = readAiFinOps(server.db, rule, limits, 90, at + 1);
    expect(before.forecasts[0].status).toBe('unresolved-cost');
    expect(before.alerts).toMatchObject([{ threshold: 30, used: '4', resetsAt: '2026-03-01T00:00:00.000Z' }]);
    settle(pending);
    const feb5 = Date.parse('2026-02-05T00:00:00.000Z');
    const to = '2026-03-01T00:00:00.000Z';
    expect(readAiFinOps(server.db, rule, limits, 90, feb5)).toMatchObject({
      retentionDays: 90, retentionFloor: null, spendStatus: 'available',
      alerts: [{ id: before.alerts[0].id, threshold: 30, used: '4', resetsAt: to }],
      forecasts: [{ currency: 'USD', period: 'monthly', status: 'estimated',
        amount: '21', basis: 'recorded-capped-attempts', from: '2026-02-01T00:00:00.000Z', to, knownAttempts: 3 }],
    });
    expect(readAiFinOps(server.db, rule, limits, 90, Date.parse(to)).forecasts[0].status).toBe('insufficient-history');
  } finally { server.close(); }
});

it('only lets administrators configure retention and makes scheduled cleanup use the current policy', async () => {
  const server = await createTestServer({ AI_USAGE_RETENTION_DAYS: '90' });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const current = (await admin.get(settingsPath).expect(200)).body.data;
    expect(current.finOps.retentionDays).toBe(90);
    await editor.get(settingsPath).expect(403);
    const save = (snapshot: typeof current, retentionDays: number) => ({
      expectedVersion: snapshot.version, values: { ...snapshot.values, finOps: { retentionDays, alertThresholds: [75] } },
    });
    await editor.put(settingsPath).set(headers).send(save(current, 0)).expect(403);
    await admin.put(settingsPath).set(headers).send(save(current, 1)).expect(400);
    const disabled = (await admin.put(settingsPath).set(headers).send(save(current, 0)).expect(200)).body.data;
    const now = Date.parse('2026-12-10T00:00:00.000Z');
    const at = Date.parse('2026-01-10T00:00:00.000Z');
    const old = { actorId: 'usr-2', stationId: null, departmentId: null, provider: 'openai', modelId: 'fixture',
      feature: 'IDEAS', requestId: 'request-old', attemptId: 'attempt-old', at,
      outcome: 'unknown', usage: {}, cost: { kind: 'unknown' } } as const;
    const fence = server.db.transaction(() => server.db.reserveAiUsageAttempt(old));
    expect(await server.db.settleAiUsageAttempt(fence, old, {
      outcome: 'success', classification: 'completed', usage: {}, cost: { kind: 'unknown' },
    })).toBe(true);
    const prune = () => runScheduledWrites(server.db, { job: 'aiUsageRetention', retentionDays: 90, now });
    expect(await prune()).toEqual({ skipped: 'disabled' });
    expect(server.db.getAiUsageRetentionFloor()).toBeNull();

    await admin.put(settingsPath).set(headers).send(save(disabled, 365)).expect(200);
    expect(await prune()).toMatchObject({ deleted: 0 });
    const latest = (await admin.get(settingsPath).expect(200)).body.data;
    await admin.put(settingsPath).set(headers).send(save(latest, 90)).expect(200);
    expect(await prune()).toMatchObject({ deleted: 1 });
    expect((await admin.get(settingsPath).expect(200)).body.data.finOps.retentionFloor).toEqual(expect.any(String));
  } finally { server.close(); }
});

it('creates one private in-app threshold notification per admin per budget window', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const current = (await admin.get(settingsPath).expect(200)).body.data;
    await admin.put(settingsPath).set(headers).send({ expectedVersion: current.version, values: {
      ...current.values, monetaryBudgets: limits, finOps: { retentionDays: null, alertThresholds: [50] },
    } }).expect(200);
    const at = Date.parse('2026-02-12T00:00:00.000Z');
    const pin = { provider: 'openai', modelId: 'fixture', currency: 'USD', priceRef: 'synthetic', pricedAt: at - 1,
      at, maximum: '5.01' } as const;
    server.db.transaction(() => {
      reserveAiMonetaryBudget(server.db, limits, pin, at);
      settleAiMonetaryBudget(server.db, pin, { kind: 'actual', amount: '1', currency: 'USD' });
    });
    const poll = () => runScheduledWrites(server.db, { job: 'aiBudgetAlerts', now: at });
    expect(await poll()).toBeGreaterThan(0);
    expect(await poll()).toBe(0);
    const alerts = server.db.listCollection('notifications').map(row => row.d).filter(row => row.type === 'AI_BUDGET_ALERT');
    expect(alerts.filter(row => row.userId === 'usr-1')).toMatchObject([
      { inAppOnly: true, linkUrl: '/settings/ai' },
    ]);
    expect(alerts.some(row => row.userId === 'usr-2')).toBe(false);
    expect(JSON.stringify(alerts)).not.toMatch(/USD|5\.01|fixture/);
  } finally { server.close(); }
});
