import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import request from 'supertest';
import { readProviderModelDirectory } from '../../src/server/aiProviderModelDirectory';
import { changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { createTestServer, loginAgent } from '../helpers';

const csrf = { 'X-NRCS-Client': 'web' };
const endpoint = (provider: string) => '/api/v1/admin/ai/providers/' + provider + '/models';

afterEach(() => vi.unstubAllGlobals());

it('lists metadata on the fixed OpenAI endpoint without returning untrusted details', async () => {
  const outbound = vi.fn(async (_url: string, _request: RequestInit) => Response.json({
    object: 'list', data: [
      { object: 'model', id: 'gpt-test', owned_by: 'private-provider-metadata' },
      { object: 'model', id: 'gpt-test' },
      { object: 'model', id: 'https://invalid.example/' },
      { object: 'model', id: 'synthetic-key-should-stay-on-server' },
    ],
  }));
  vi.stubGlobal('fetch', outbound);
  const directory = await readProviderModelDirectory('openai', 'synthetic-key-should-stay-on-server');
  expect(directory).toEqual({ provider: 'openai', state: 'available', models: [{ id: 'gpt-test' }], partial: false });
  expect(outbound).toHaveBeenCalledTimes(1);
  const [url, init] = outbound.mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/models');
  expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store', headers: { Authorization: 'Bearer synthetic-key-should-stay-on-server' } });
  expect(init.body).toBeUndefined();
});

it('lists Gemini generation methods without leaking pagination tokens', async () => {
  const outbound = vi.fn(async (_url: string, _request: RequestInit) => Response.json({
    models: [
      {
        name: 'models/gemini-synthetic', displayName: 'نموذج تجريبي',
        supportedGenerationMethods: ['generateContent'], inputTokenLimit: 128_000, outputTokenLimit: 4096,
      },
      { name: 'models/embedding-fixture', supportedGenerationMethods: ['embedContent'] },
    ],
    nextPageToken: 'synthetic-page-token',
  }));
  vi.stubGlobal('fetch', outbound);
  const data = await readProviderModelDirectory('gemini', 'synthetic-gemini-key');
  expect(data).toEqual({
    provider: 'gemini', state: 'available', models: [{
      id: 'gemini-synthetic', title: 'نموذج تجريبي', capabilities: ['generateContent'],
      inputTokenLimit: 128_000, outputTokenLimit: 4096,
    }], partial: true,
  });
  expect(outbound).toHaveBeenCalledExactlyOnceWith(
    'https://generativelanguage.googleapis.com/v1beta/models?pageSize=250',
    expect.objectContaining({ headers: { 'x-goog-api-key': 'synthetic-gemini-key', Accept: 'application/json' } }),
  );
});

it('returns documented OpenRouter capabilities and exact USD token offers, omitting unknown rates or metadata', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({
    data: [
      {
        id: 'vendor/fixture', name: 'Fixture Vision', context_length: 150_000,
        top_provider: { max_completion_tokens: 8000 },
        architecture: { input_modalities: ['text', 'image', 'text'], output_modalities: ['text'] },
        supported_parameters: ['structured_outputs', 'tools', 'untrusted<script>'],
        pricing: { prompt: '5e-7', completion: '0.0000012300', input_cache_read: '0', input_cache_write: '-1', request: '900' },
      },
      {
        id: 'vendor/redacted', name: 'The synthetic-credential was used', context_length: '10',
        architecture: { input_modalities: [{ unsafe: true }] },
        supported_parameters: ['synthetic-credential', 'evil value'],
        pricing: { prompt: '900e+99', completion: 0 },
      },
    ],
  })));
  const directory = await readProviderModelDirectory('openrouter', 'synthetic-credential');
  expect(directory.models).toEqual([
    {
      id: 'vendor/fixture', title: 'Fixture Vision', contextTokens: 150_000, outputTokenLimit: 8000,
      inputModalities: ['text', 'image'], outputModalities: ['text'], capabilities: ['structured_outputs', 'tools'],
      prices: { currency: 'USD', unit: 'token', input: '0.0000005', output: '0.00000123', cacheRead: '0' },
    },
    { id: 'vendor/redacted' },
  ]);
});

it('uses OpenRouter’s account-scoped listing and returns only bounded identifiers', async () => {
  const data = Array.from({ length: 510 }, (_, i) => ({ id: 'vendor/fixture-' + i + ':free', description: 'raw detail' }));
  const outbound = vi.fn(async () => Response.json({ data }));
  vi.stubGlobal('fetch', outbound);
  const directory = await readProviderModelDirectory('openrouter', 'synthetic-openrouter-key');
  expect(directory.state).toBe('available');
  expect(directory.partial).toBe(true);
  expect(directory.models).toHaveLength(500);
  expect(directory.models[0]).toEqual({ id: 'vendor/fixture-0:free' });
  expect(outbound).toHaveBeenCalledExactlyOnceWith('https://openrouter.ai/api/v1/models/user',
    expect.objectContaining({ headers: { Authorization: 'Bearer synthetic-openrouter-key', Accept: 'application/json' } }));
});

it('discovers Anthropic model summaries and reports one page of advertised capabilities', async () => {
  const outbound = vi.fn(async () => Response.json({
    has_more: true, last_id: 'synthetic-pagination-id',
    data: [{
      type: 'model', id: 'claude-fixture', display_name: 'Claude Fixture', max_input_tokens: 200_000, max_tokens: 4096,
      capabilities: { image_input: { supported: true }, pdf_input: { supported: false }, thinking: { supported: true } },
    }],
  }));
  vi.stubGlobal('fetch', outbound);
  expect(await readProviderModelDirectory('anthropic', 'synthetic-anthropic-secret')).toEqual({
    provider: 'anthropic', state: 'available', partial: true, models: [{
      id: 'claude-fixture', title: 'Claude Fixture', inputTokenLimit: 200_000, outputTokenLimit: 4096,
      inputModalities: ['image'], capabilities: ['image_input', 'thinking'],
    }],
  });
  expect(outbound).toHaveBeenCalledExactlyOnceWith('https://api.anthropic.com/v1/models',
    expect.objectContaining({ headers: {
      'anthropic-version': '2023-06-01', 'x-api-key': 'synthetic-anthropic-secret', Accept: 'application/json',
    } }));
});

it('discovers DeepSeek model metadata from its list endpoint without inferring tariff amounts', async () => {
  const outbound = vi.fn(async () => Response.json({
    object: 'list', data: [{
      object: 'model', id: 'deepseek-fixture', name: 'DeepSeek Fixture', context_window: 200_000, max_output_tokens: 8192,
      input_modalities: ['image', 'text'], output_modalities: ['text'], effort: { supported_levels: ['low', 'high'] },
      api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history', tool_update: 'addition-only' } },
      pricing: { prompt: '0.000001' },
    }],
  }));
  vi.stubGlobal('fetch', outbound);
  expect(await readProviderModelDirectory('deepseek', 'synthetic-deepseek-secret')).toEqual({
    provider: 'deepseek', state: 'available', partial: false, models: [{
      id: 'deepseek-fixture', title: 'DeepSeek Fixture', contextTokens: 200_000, outputTokenLimit: 8192,
      inputModalities: ['image', 'text'], outputModalities: ['text'], capabilities: ['reasoning_effort', 'anthropic_messages'],
    }],
  });
  expect(outbound).toHaveBeenCalledExactlyOnceWith('https://api.deepseek.com/models',
    expect.objectContaining({ headers: { Authorization: 'Bearer synthetic-deepseek-secret', Accept: 'application/json' } }));
});

it.each([
  ['authentication-failed', () => new Response('private failure', { status: 401 })],
  ['authentication-failed', () => new Response('private failure', { status: 403 })],
  ['rate-limited', () => new Response(null, { status: 429 })],
  ['timeout', () => { throw new DOMException('private details', 'TimeoutError'); }],
  ['unavailable', () => Response.redirect('https://invalid.example', 302)],
  ['unavailable', () => Response.json({ object: 'list', data: 'missing model list' })],
  ['unavailable', () => new Response('x'.repeat(2 * 1024 * 1024 + 1))],
] as const)('returns %s with an empty model list on a provider failure', async (state, fixture) => {
  vi.stubGlobal('fetch', vi.fn(async () => fixture()));
  expect(await readProviderModelDirectory('openai', 'synthetic-key')).toEqual({
    provider: 'openai', state, models: [], partial: false,
  });
});

it('requires an administrator request and uses a short-lived discovery cache only for the configured credential', async () => {
  const server = await createTestServer({
    AI_OPENAI_CONNECTION_CHECK_ENABLED: 'true', OPENAI_API_KEY: 'fixture-server-key',
  });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const outbound = vi.fn(async () => Response.json({ object: 'list', data: [{ object: 'model', id: 'fixture-v1' }] }));
    vi.stubGlobal('fetch', outbound);
    const path = endpoint('openai');
    await request(server.app).post(path).set(csrf).send({}).expect(401);
    await editor.post(path).set(csrf).send({}).expect(403);
    await admin.post(path).send({}).expect(403);
    await admin.post(path).set(csrf).send({ url: 'https://invalid.example' }).expect(400);
    await admin.post(path + '?model=ignored').set(csrf).send({}).expect(400);
    const review = await admin.post(path + '-review').set(csrf).send({}).expect(200);
    expect(review.body.data).toEqual({ provider: 'openai', capability: 'model-directory', profile: null, review: null });
    expect(outbound).not.toHaveBeenCalled();
    const first = await admin.post(path).set(csrf).send({}).expect(200);
    const second = await admin.post(path).set(csrf).send({}).expect(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(second.body).toEqual(first.body);
    expect(first.body.data.models).toEqual([{ id: 'fixture-v1' }]);
    expect(outbound).toHaveBeenCalledTimes(1);
    expect(server.db.getMeta('ai_daily_request_budget')).toBeNull();
  } finally {
    server.close();
  }
});

it('requires a fresh directory-specific vault review and discards the previous credential’s cached models after rotation', async () => {
  const server = await createTestServer({
    AI_OPENROUTER_CONNECTION_CHECK_ENABLED: 'true', STORED_SECRETS_KEY: randomBytes(32).toString('hex'),
  });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: server.db.dbId };
    const initial = readAiVaultMetadata(server.db, binding, () => true);
    if (initial.kind !== 'ready') throw new Error('Test vault unavailable');
    const installed = changeAiVault(server.db, binding, () => true, {
      action: 'create', provider: 'openrouter', name: 'مرجع الاختبار', purpose: 'provider-check', scopes: ['system-admin'],
      selected: true, expectedVersion: initial.version, secret: 'synthetic-vault-original',
    });
    if (installed.kind !== 'ready') throw new Error('Test profile unavailable');

    const outbound = vi.fn(async (_url: string, init: RequestInit) => {
      const credential = new Headers(init.headers).get('authorization');
      return Response.json({ data: [{ id: credential?.endsWith('-rotated') ? 'fixture/rotated' : 'fixture/original' }] });
    });
    vi.stubGlobal('fetch', outbound);
    const path = endpoint('openrouter');
    await admin.post(path).set(csrf).send({}).expect(409);
    const forCheck = await admin.post('/api/v1/admin/ai/providers/openrouter/check-review').set(csrf).send({}).expect(200);
    await admin.post(path).set(csrf).send({ review: forCheck.body.data.review }).expect(409);
    expect(outbound).not.toHaveBeenCalled();

    const pending = await admin.post(path + '-review').set(csrf).send({}).expect(200);
    expect(pending.body.data.capability).toBe('model-directory');
    const first = await admin.post(path).set(csrf).send({ review: pending.body.data.review }).expect(200);
    expect(first.body.data.models).toEqual([{ id: 'fixture/original' }]);
    await admin.post(path).set(csrf).send({ review: pending.body.data.review }).expect(409);
    const stale = await admin.post(path + '-review').set(csrf).send({}).expect(200);
    const rotated = changeAiVault(server.db, binding, () => true, {
      action: 'rotate', id: installed.profiles[0].id, expectedVersion: installed.version, secret: 'synthetic-vault-rotated',
    });
    expect(rotated.kind).toBe('ready');
    await admin.post(path).set(csrf).send({ review: stale.body.data.review }).expect(409);
    const fresh = await admin.post(path + '-review').set(csrf).send({}).expect(200);
    const second = await admin.post(path).set(csrf).send({ review: fresh.body.data.review }).expect(200);
    expect(second.body.data.models).toEqual([{ id: 'fixture/rotated' }]);
    expect(outbound).toHaveBeenCalledTimes(2);
  } finally {
    server.close();
  }
});

it.each([
  {
    provider: 'anthropic', settings: {
      AI_ANTHROPIC_CONNECTION_CHECK_ENABLED: 'true', ANTHROPIC_API_KEY: 'synthetic-provider-key', ANTHROPIC_MODEL: 'claude-fixture',
    },
    url: 'https://api.anthropic.com/v1/models/claude-fixture',
    reply: { type: 'model', id: 'claude-fixture-resolved' },
  },
  {
    provider: 'deepseek', settings: {
      AI_DEEPSEEK_CONNECTION_CHECK_ENABLED: 'true', DEEPSEEK_API_KEY: 'synthetic-provider-key', DEEPSEEK_MODEL: 'deepseek-fixture',
    },
    url: 'https://api.deepseek.com/models',
    reply: { object: 'list', data: [{ object: 'model', id: 'deepseek-fixture' }] },
  },
] as const)('verifies the configured $provider model through its documented metadata endpoint', async fixture => {
  const server = await createTestServer(Object.fromEntries(Object.entries(fixture.settings)));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const outbound = vi.fn(async () => Response.json(fixture.reply));
    vi.stubGlobal('fetch', outbound);
    const path = '/api/v1/admin/ai/providers/' + fixture.provider + '/check';
    const { body } = await admin.post(path).set(csrf).send({}).expect(200);
    expect(body.check).toEqual({ provider: fixture.provider, capability: 'model-lookup', state: 'verified' });
    expect(outbound).toHaveBeenCalledExactlyOnceWith(fixture.url, expect.objectContaining({ method: 'GET' }));
  } finally {
    server.close();
  }
});
