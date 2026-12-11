import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { AI_VAULT_REGISTRY } from '../../src/server/aiCredentialVault';

const settingsPath = '/api/v1/admin/ai/service-settings';
const copilotPath = '/api/v1/ai/copilot';
const statusPath = '/api/v1/ai/status';
const headers = { 'X-NRCS-Client': 'web' };

it('honors independently pinned features in newsroom and programmes without honoring client overrides', async () => {
  const server = await createTestServer({ OPENROUTER_API_KEY: 'synthetic-only', OPENAI_API_KEY: 'unused' });
  const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
    Response.json({ choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }] }));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    vi.stubGlobal('fetch', fetch);
    const initial = (await admin.get(settingsPath).expect(200)).body.data;
    const routing = {
      newsroom: { IDEAS: { provider: 'openrouter', model: 'fixture/news' }, GUESTS: null },
      programmes: { IDEAS: { provider: 'openrouter', model: 'fixture/programmes' } },
    };
    await admin.put(settingsPath).set(headers).send({ expectedVersion: initial.version, values: {
      ...initial.values, defaultProvider: 'openai', featureRoutes: routing,
    } }).expect(200);
    const credentials = (await producer.get(statusPath + '?workspace=programmes').expect(200)).body;
    expect(credentials.featureProviders).toEqual({ IDEAS: routing.programmes.IDEAS });
    expect(credentials.featurePolicyRevision).toMatch(/^[a-f0-9]{64}$/);
    const submit = (input: object) => producer.post(copilotPath).set(headers).send({ mode: 'IDEAS', content: 'موضوع تجريبي', ...input });
    await submit({ workspace: 'programmes', featurePolicyRevision: 'stale-policy' }).expect(409).expect(res => {
      expect(res.body.code).toBe('AI_SERVICE_SETTINGS_CHANGED');
    });
    await submit({ workspace: 'programmes', featurePolicyRevision: credentials.featurePolicyRevision }).expect(200);
    await submit({}).expect(200);
    await submit({ workspace: 'newsroom', provider: 'openai' }).expect(409).expect(res => {
      expect(res.body.code).toBe('AI_FEATURE_ROUTE_CONFLICT');
    });
    await submit({ workspace: 'newsroom', provider: 'google-account' }).expect(409);
    await submit({ workspace: 'newsroom', sensitive: true }).expect(400);
    await submit({ mode: 'GUESTS' }).expect(503).expect(res => {
      expect(res.body.code).toBe('AI_FEATURE_DISABLED');
    });
    expect(fetch.mock.calls.map(([, request]) => JSON.parse(String(request.body)).model)).toEqual(['fixture/programmes', 'fixture/news']);
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('validates text-only route models and honours persisted monetary caps without requiring usage reports', async () => {
  const server = await createTestServer({ OPENROUTER_API_KEY: 'synthetic-only', AI_DAILY_REQUESTS: '8' });
  const fetch = vi.fn(async () => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }],
    usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, cost: 0.03 },
  }));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    vi.stubGlobal('fetch', fetch);
    const initial = (await admin.get(settingsPath).expect(200)).body.data;
    const save = (settings: object) => admin.put(settingsPath).set(headers).send({
      expectedVersion: initial.version, values: { ...initial.values, ...settings },
    });
    await save({ featureRoutes: { programmes: { IDEAS: { provider: 'openai', model: 'text-embedding-3-small' } } } }).expect(400);
    await save({ featureRoutes: { programmes: { PROOFREAD: null } } }).expect(400);
    const price = {
      provider: 'openrouter', modelId: 'fixture/capped', currency: 'USD', priceRef: 'reviewed-fixture',
      pricedAt: new Date(Date.now() - 86_400_000).toISOString(), validUntil: new Date(Date.now() + 86_400_000).toISOString(),
      inputPerMillion: '0.1', outputPerMillion: '0.2', maxChargePerAttempt: '0.05',
    };
    await save({ textTariffs: [price, price] }).expect(400);
    await save({ defaultProvider: 'openrouter', models: { ...initial.values.models, openrouter: price.modelId },
      monetaryBudgets: { USD: { daily: '0.07' } }, textTariffs: [price], meteringEnabled: false, reportsEnabled: false }).expect(200);
    expect(fetch).not.toHaveBeenCalled();
    const submit = () => producer.post(copilotPath).set(headers).send({ mode: 'IDEAS', content: 'موضوع تجريبي' });
    await submit().expect(200);
    await submit().expect(429).expect(res => {
      expect(res.body.code).toBe('AI_MONETARY_BUDGET');
      expect(Number(res.headers['retry-after'])).toBeGreaterThan(0);
    });
    expect(fetch).toHaveBeenCalledOnce();
    const { values, spend } = (await admin.get(settingsPath).expect(200)).body.data;
    expect(values.textTariffs).toEqual([price]);
    expect(spend.budgets).toEqual([expect.objectContaining({ currency: 'USD', spent: '0.03', limit: '0.07' })]);
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('rechecks the legacy credential immediately before the provider launch', async () => {
  const server = await createTestServer({ OPENROUTER_API_KEY: 'synthetic-only', AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  const fetch = vi.fn();
  const reserve = server.db.reserveAiUsageAttempt.bind(server.db);
  const admission = vi.spyOn(server.db, 'reserveAiUsageAttempt').mockImplementation(attempt => {
    const held = reserve(attempt);
    server.db.setMeta(AI_VAULT_REGISTRY, JSON.stringify({
      dbId: server.db.dbId, revision: 0, profiles: [], selected: { 'openrouter:copilot': null },
    }));
    return held;
  });
  try {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    vi.stubGlobal('fetch', fetch);
    await producer.post(copilotPath).set(headers).send({ mode: 'IDEAS', content: 'موضوع تجريبي' })
      .expect(409).expect(res => expect(res.body.code).toBe('AI_CREDENTIAL_CHANGED'));
    expect(admission).toHaveBeenCalledOnce();
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    admission.mockRestore();
    server.close();
  }
});

it('does not fall back when a provider is disabled or settings are unreadable', async () => {
  const server = await createTestServer({ OPENROUTER_API_KEY: 'synthetic-only', OPENAI_API_KEY: 'unused' });
  const fetch = vi.fn();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    vi.stubGlobal('fetch', fetch);
    const initial = (await admin.get(settingsPath).expect(200)).body.data;
    await admin.put(settingsPath).set(headers).send({ expectedVersion: initial.version, values: {
      ...initial.values, defaultProvider: 'openrouter',
      providerEnabled: { openai: true, openrouter: false, gemini: false },
      featureRoutes: { programmes: { QUESTIONS: { provider: 'openrouter', model: 'fixture/programmes' } } },
    } }).expect(200);
    const status = (await producer.get(statusPath + '?workspace=programmes').expect(200)).body;
    expect(status.defaultProvider).toBeNull();
    expect(status.providers.map((provider: { id: string }) => provider.id)).toEqual(['openai']);
    expect(status.featureProviders).toEqual({ QUESTIONS: null });
    await producer.post(copilotPath).set(headers).send({ mode: 'QUESTIONS', workspace: 'programmes', content: 'سؤال' })
      .expect(503).expect(res => expect(res.body.code).toBe('AI_PROVIDER_DISABLED'));
    await producer.post(copilotPath).set(headers).send({ mode: 'QUESTIONS', provider: 'gemini', content: 'سؤال' })
      .expect(503).expect(res => expect(res.body.code).toBe('AI_PROVIDER_DISABLED'));
    server.db.setMeta('integrations.aiGateway.servicePreferences.v1', '{"values":{"invalid":true}}');
    await producer.post(copilotPath).set(headers).send({ mode: 'QUESTIONS', content: 'سؤال' })
      .expect(503).expect(res => expect(res.body.code).toBe('AI_SERVICE_SETTINGS_UNAVAILABLE'));
    expect(fetch).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

