import { expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/server/config';
import { effectiveAiServiceConfig } from '../../src/server/aiServicePreferences';
import { createTestServer, loginAgent } from '../helpers';

const route = '/api/v1/admin/ai/service-settings';
const headers = { 'X-NRCS-Client': 'web' };

it('enables administrative controls in real deployments without requiring an API key', () => {
  const config = loadConfig({ NODE_ENV: 'production', SEED_DEMO_DATA: 'false' });
  expect(config.aiProviderCatalogEnabled).toBe(true);
  expect(config.aiPersonalUsageSummaryEnabled).toBe(true);
  expect(config.aiAdminUsageReportEnabled).toBe(true);
  expect(config.openAiConnectionCheckEnabled && config.geminiConnectionCheckEnabled && config.openRouterConnectionCheckEnabled).toBe(true);
  expect(config.defaultAiProvider).toBeNull();
  expect(loadConfig({ NODE_ENV: 'production', AI_PROVIDER_CATALOG_ENABLED: 'false', SEED_DEMO_DATA: 'false' }).aiProviderCatalogEnabled).toBe(false);
});

it('persists admin policy independently of old env toggles, with account-bound revisions and no credential disclosure', async () => {
  const server = await createTestServer({ AI_PROVIDER_CATALOG_ENABLED: 'false', AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'false',
    OPENROUTER_API_KEY: 'synthetic-not-returned', AI_DAILY_REQUESTS: '8' });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const otherSession = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    await editor.get(route).expect(403);
    const initial = (await admin.get(route).expect(200)).body.data;
    expect(JSON.stringify(initial)).not.toContain('synthetic-not-returned');
    expect(initial.values.catalogEnabled).toBe(false);
    const values = { ...initial.values, generationEnabled: false, catalogEnabled: true, meteringEnabled: true,
      reportsEnabled: true, dailyRequests: 3, models: { ...initial.values.models, openrouter: 'openai/gpt-4.1-mini' },
      defaultProvider: 'openrouter' };
    const payload = { expectedVersion: initial.version, values };
    await editor.put(route).set(headers).send(payload).expect(403);
    await otherSession.put(route).set(headers).send(payload).expect(409);
    await admin.put(route).set(headers).send({ ...payload, values: { ...values, apiKey: 'forbidden' } }).expect(400);
    await admin.put(route).set(headers).send(payload).expect(200);
    await admin.put(route).set(headers).send(payload).expect(409);
    const runtime = effectiveAiServiceConfig(server.db, server.config);
    expect(runtime.generationEnabled).toBe(false);
    expect(runtime.config.aiUsage.dailyRequests).toBe(3);
    expect(runtime.config.aiAdminUsageReportEnabled).toBe(true);
    expect(runtime.config.defaultAiProvider).toBe('openrouter');
    expect(runtime.config.openrouter.apiKey).toBe('synthetic-not-returned');
    await admin.get('/api/v1/admin/ai/providers').expect(200);
    expect((await editor.get('/api/v1/ai/status').expect(200)).body.configured).toBe(false);
    await editor.post('/api/v1/ai/copilot').set(headers).send({ mode: 'IDEAS', provider: 'openrouter', title: 'موضوع' }).expect(503);
  } finally { server.close(); }
});

it('uses the reviewed model, default provider and request cap on the next dispatch without restarting', async () => {
  const server = await createTestServer({ OPENROUTER_API_KEY: 'fixture-router-key', AI_DAILY_REQUESTS: '9' });
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => Response.json({
    choices: [{ finish_reason: 'stop', message: { content: '{"suggestions":[]}' } }],
    usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3, cost: 0.01 },
  }));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    vi.stubGlobal('fetch', fetch);
    const initial = (await admin.get(route).expect(200)).body.data;
    const values = { ...initial.values, generationEnabled: true, defaultProvider: 'openrouter',
      dailyRequests: 1, meteringEnabled: true, reportsEnabled: true,
      models: { ...initial.values.models, openrouter: 'fixture/model-after-review' } };
    await admin.put(route).set(headers).send({ expectedVersion: initial.version, values }).expect(200);
    expect(fetch).not.toHaveBeenCalled();
    const status = (await producer.get('/api/v1/ai/status').expect(200)).body;
    expect(status.defaultProvider).toBe('openrouter');
    expect(status.providers).toContainEqual({ id: 'openrouter', model: 'fixture/model-after-review' });
    expect(status.budget.limit).toBe(1);
    await producer.post('/api/v1/ai/copilot').set(headers).send({ mode: 'QUESTIONS', content: 'تحضير مقابلة' }).expect(200);
    expect(fetch).toHaveBeenCalledOnce();
    expect(JSON.parse(String(fetch.mock.calls[0][1].body)).model).toBe('fixture/model-after-review');
    await producer.post('/api/v1/ai/copilot').set(headers).send({ mode: 'QUESTIONS', content: 'تحضير مقابلة' }).expect(429);
    expect(fetch).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});
