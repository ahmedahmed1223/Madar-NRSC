import { afterEach, expect, it, vi } from 'vitest';
import { runCopilot } from '../../src/server/ai';
import { loadConfig } from '../../src/server/config';
import { createTestServer, loginAgent } from '../helpers';

const answer = '{"suggestions":[{"title":"زاوية","reason":"اقتراح تجريبي"}]}';
const anthropicResponse = () => Response.json({
  stop_reason: 'end_turn', content: [{ type: 'text', text: answer }],
  usage: { input_tokens: 3, output_tokens: 5 },
});
const deepSeekResponse = () => Response.json({
  choices: [{ finish_reason: 'stop', message: { content: answer } }],
  usage: { prompt_tokens: 2, completion_tokens: 9, total_tokens: 11 },
});

afterEach(() => vi.unstubAllGlobals());

it('stops configured fallback at the first insufficient balance, including on a secondary provider', async () => {
  const server = await createTestServer({
    OPENAI_API_KEY: 'fixture-openai', ANTHROPIC_API_KEY: 'fixture-anthropic', DEEPSEEK_API_KEY: 'fixture-deepseek',
  });
  const headers = { 'X-NRCS-Client': 'web' };
  const path = '/api/v1/admin/ai/service-settings';
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const original = (await admin.get(path).expect(200)).body.data;
    await admin.put(path).set(headers).send({ expectedVersion: original.version, values: {
      ...original.values, defaultProvider: 'openai', fallbackProviders: ['anthropic', 'deepseek'],
    } }).expect(200);
    const fetch = vi.fn(async () => deepSeekResponse())
      .mockResolvedValueOnce(Response.json({ error: { type: 'insufficient_quota', message: 'private' } }, { status: 429 }))
      .mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ error: { message: 'Your credit balance is too low. private' } }, { status: 400 }));
    vi.stubGlobal('fetch', fetch);
    for (const calls of [1, 3]) {
      const result = await producer.post('/api/v1/ai/copilot').set(headers)
        .send({ mode: 'IDEAS', content: 'موضوع تجريبي' }).expect(502);
      expect(result.body).toMatchObject({ code: 'AI_PROVIDER_INSUFFICIENT_CREDIT', error: expect.stringContaining('رصيد') });
      expect(result.text).not.toContain('private');
      expect(fetch).toHaveBeenCalledTimes(calls);
    }
  } finally { server.close(); }
});

it.each([
  ['anthropic', 'ANTHROPIC_API_KEY', 'https://api.anthropic.com/v1/messages', 'claude-sonnet-5', 'x-api-key', 'synthetic-fixture', anthropicResponse, { input: 3, output: 5 }],
  ['deepseek', 'DEEPSEEK_API_KEY', 'https://api.deepseek.com/chat/completions', 'deepseek-flash', 'Authorization', 'Bearer synthetic-fixture', deepSeekResponse, { input: 2, output: 9, total: 11 }],
] as const)('uses the fixed %s endpoint and maps usage without retrying', async (provider, envKey, url, model, header, key, fixture, usage) => {
  const config = loadConfig({ NODE_ENV: 'test', [envKey]: 'synthetic-fixture' });
  const fetch = vi.fn(async (_url: string, _init: RequestInit) => fixture());
  vi.stubGlobal('fetch', fetch);
  const observeUsage = vi.fn();
  await expect(runCopilot(config, { mode: 'IDEAS', provider, content: 'موضوع تجريبي' }, undefined, { observeUsage }))
    .resolves.toEqual({ type: 'IDEAS', suggestions: [{ title: 'زاوية', reason: 'اقتراح تجريبي' }] });
  expect(fetch).toHaveBeenCalledOnce();
  const [endpoint, request] = fetch.mock.calls[0];
  expect(endpoint).toBe(url);
  expect(request).toMatchObject({ method: 'POST', redirect: 'error', headers: { [header]: key } });
  const body = JSON.parse(String(request.body));
  expect(body).toMatchObject({ model });
  expect(body).toMatchObject(provider === 'anthropic'
    ? { output_config: { format: { type: 'json_schema', schema: { type: 'object' } } } }
    : { response_format: { type: 'json_object' }, thinking: { type: 'disabled' } });
  expect(JSON.stringify(body)).toContain('موضوع تجريبي');
  expect(observeUsage).toHaveBeenCalledWith(expect.objectContaining({ usage, cost: { kind: 'unknown' } }));
  fetch.mockClear().mockResolvedValueOnce(new Response('private fixture', { status: 429 }));
  await expect(runCopilot(config, { mode: 'IDEAS', provider })).rejects.toMatchObject({ classification: 'rate-limited' });
  expect(fetch).toHaveBeenCalledOnce();
});

it('allows reviewed hosted routing by feature and stops after a provider is disabled', async () => {
  const server = await createTestServer({ ANTHROPIC_API_KEY: 'fixture-anthropic', DEEPSEEK_API_KEY: 'fixture-deepseek' });
  const fetch = vi.fn(async (url: string) => url.startsWith('https://api.anthropic.com/') ? anthropicResponse() : deepSeekResponse());
  const headers = { 'X-NRCS-Client': 'web' };
  const path = '/api/v1/admin/ai/service-settings';
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    vi.stubGlobal('fetch', fetch);
    const original = (await admin.get(path).expect(200)).body.data;
    const values = {
      ...original.values, defaultProvider: 'anthropic',
      featureRoutes: { programmes: { IDEAS: { provider: 'deepseek', model: 'deepseek-flash' } } },
    };
    await admin.put(path).set(headers).send({ expectedVersion: original.version, values }).expect(200);
    const submit = (extra: object) =>
      producer.post('/api/v1/ai/copilot').set(headers).send({ mode: 'IDEAS', content: 'موضوع تجريبي', ...extra });
    await submit({ workspace: 'programmes', provider: 'anthropic' }).expect(409);
    await submit({ workspace: 'programmes' }).expect(200);
    await submit({ workspace: 'newsroom' }).expect(200);
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://api.deepseek.com/chat/completions', 'https://api.anthropic.com/v1/messages',
    ]);
    const saved = (await admin.get(path).expect(200)).body.data;
    await admin.put(path).set(headers).send({ expectedVersion: saved.version,
      values: { ...values, providerEnabled: { ...values.providerEnabled, deepseek: false } },
    }).expect(200);
    await submit({ workspace: 'programmes' }).expect(503).expect(res => expect(res.body.code).toBe('AI_PROVIDER_DISABLED'));
    expect(fetch).toHaveBeenCalledTimes(2);
  } finally { server.close(); }
});
