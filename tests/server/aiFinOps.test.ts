import { expect, it } from 'vitest';
import { readAiFinOps } from '../../src/server/aiFinOps';
import { reserveAiMonetaryBudget, settleAiMonetaryBudget } from '../../src/server/aiMonetaryBudget';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { createTestServer, loginAgent } from '../helpers';

const limits = { USD: { monthly: '10' } };
const rule = { retentionDays: null, alertThresholds: [30, 50, 100] };
const settingsPath = '/api/v1/admin/ai/service-settings';
const headers = { 'X-NRCS-Client': 'web' };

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
