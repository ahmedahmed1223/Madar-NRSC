import { afterAll, afterEach, beforeAll, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/admin/ai/providers/openai/check';
const headers = { 'X-NRCS-Client': 'web' };
const syntheticKey = 'synthetic-key-kept-on-server';
const model = 'gpt-fixture-model';
const fixtureSettings = { OPENAI_API_KEY: syntheticKey, OPENAI_MODEL: model };
let enabled: Awaited<ReturnType<typeof createTestServer>>;
let admin: request.Agent;
let editor: request.Agent;

beforeAll(async () => {
  enabled = await createTestServer({ ...fixtureSettings, AI_OPENAI_CONNECTION_CHECK_ENABLED: 'true' });
  admin = await loginAgent(enabled.app, 'admin@akhbar.tv');
  editor = await loginAgent(enabled.app, 'editor@akhbar.tv');
});

afterEach(() => vi.unstubAllGlobals());
afterAll(() => enabled?.close());

it('requires an active authenticated administrator, trusted POST and an empty body before any provider lookup', async () => {
  const fetch = vi.fn(async () => { throw new Error('unexpected provider lookup'); });
  vi.stubGlobal('fetch', fetch);
  expect((await request(enabled.app).post(endpoint).set(headers).send({})).status).toBe(401);
  expect((await editor.post(endpoint).set(headers).send({})).status).toBe(403);
  expect((await admin.post(endpoint).send({})).body.code).toBe('CSRF');
  expect((await admin.post(endpoint).set(headers).send({ model: 'ignored', title: 'private article' })).status).toBe(400);
  expect((await admin.post(endpoint).set(headers).send([])).status).toBe(400);
  expect((await admin.post(endpoint + '?model=ignored').set(headers).send({})).status).toBe(400);
  expect((await admin.post(endpoint).set(headers).type('text/plain').send('private article')).status).toBe(400);
  const temporary = await loginAgent(enabled.app, 'admin@akhbar.tv');
  const [liveUser] = enabled.db.listCollection('users').filter(row => row.d.email === 'admin@akhbar.tv');
  enabled.db.writeRow('users', liveUser.id, { ...liveUser.d, isActive: false }, liveUser.p, null);
  try {
    expect([401, 403]).toContain((await temporary.post(endpoint).set(headers).send({})).status);
  } finally { enabled.db.writeRow('users', liveUser.id, liveUser.d, liveUser.p, null); }
  expect((await editor.get('/api/v1/admin/runtime')).status).toBe(403);
  expect(fetch).not.toHaveBeenCalled();
});

it('fails closed by default and distinguishes a missing configured key without contacting the provider', async () => {
  const fetch = vi.fn(async () => { throw new Error('unexpected provider lookup'); });
  vi.stubGlobal('fetch', fetch);
  for (const [env, state] of [[fixtureSettings, 'disabled'],
    [{ OPENAI_API_KEY: '', AI_OPENAI_CONNECTION_CHECK_ENABLED: 'true' }, 'not-configured'],
    [{ ...fixtureSettings, OPENAI_MODEL: 'https://invalid.example/model', AI_OPENAI_CONNECTION_CHECK_ENABLED: 'true' }, 'unavailable']] as const) {
    const server = await createTestServer(env);
    try {
      const operator = await loginAgent(server.app, 'admin@akhbar.tv');
      const runtime = await operator.get('/api/v1/admin/runtime');
      expect(runtime.body.data.openAiConnectionCheck).toBe(state === 'unavailable' ? 'available' : state);
      expect(runtime.headers['cache-control']).toBe('no-store');
      expect(runtime.text).not.toMatch(/synthetic-key|fixture-model|invalid\.example/);
      const result = await operator.post(endpoint).set(headers).send({});
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ success: true, check: { provider: 'openai', capability: 'model-lookup', state } });
    } finally { server.close(); }
  }
  expect(fetch).not.toHaveBeenCalled();
});

it('checks only the configured model at an immutable HTTPS destination and redacts provider output', async () => {
  const fetch = vi.fn(async (_target: string, _init: RequestInit) =>
    Response.json({ object: 'model', id: model, internal: 'unsafe-provider-diagnostic' }));
  vi.stubGlobal('fetch', fetch);
  const runtime = await admin.get('/api/v1/admin/runtime');
  expect(runtime.body.data.openAiConnectionCheck).toBe('available');
  expect(fetch).not.toHaveBeenCalled();
  const result = await admin.post(endpoint).set(headers).send({});
  expect(result.status).toBe(200);
  expect(result.headers['cache-control']).toBe('no-store');
  expect(result.body).toEqual({ success: true, check: { provider: 'openai', capability: 'model-lookup', state: 'verified' } });
  const [target, init] = fetch.mock.calls[0];
  expect(target).toBe('https://api.openai.com/v1/models/' + model);
  expect(init).toMatchObject({method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + syntheticKey }});
  expect(init.body).toBeUndefined();
  expect(init.signal).toBeInstanceOf(AbortSignal);
  expect(result.text).not.toMatch(/synthetic-key|fixture-model|unsafe-provider/);
  expect(enabled.db.getMeta('ai_daily_request_budget')).toBe(null);
});

it('projects safe failure categories with one provider lookup per request', async () => {
  const fetch = vi.fn(async (_target: string, _init: RequestInit) => new Response(null, { status: 401 }));
  vi.stubGlobal('fetch', fetch);
  for (const [make, state] of [
    [async () => new Response('unsafe upstream error', { status: 401 }), 'authentication-failed'],
    [async () => new Response(null, { status: 429 }), 'rate-limited'],
    [async () => { throw new DOMException('private timeout details', 'TimeoutError'); }, 'timeout'],
    [async () => Response.redirect('https://invalid.example', 302), 'unavailable'],
    [async () => Response.json({ object: 'model', id: 'not-configured-model' }), 'unavailable'],
    [async () => new Response('x'.repeat(65_537)), 'unavailable'],
  ] as const) {
    fetch.mockImplementationOnce(make);
    const result = await admin.post(endpoint).set(headers).send({});
    expect(result.body).toEqual({ success: true, check: { provider: 'openai', capability: 'model-lookup', state } });
  }
  expect(fetch).toHaveBeenCalledTimes(6);
});

it('caps administrative checks without invoking the provider for the ninth request', async () => {
  const server = await createTestServer({ ...fixtureSettings, AI_OPENAI_CONNECTION_CHECK_ENABLED: 'true' });
  const fetch = vi.fn(async () => Response.json({ object: 'model', id: model }));
  vi.stubGlobal('fetch', fetch);
  try {
    const operator = await loginAgent(server.app, 'admin@akhbar.tv');
    for (let i = 0; i < 8; i++) expect((await operator.post(endpoint).set(headers).send({})).status).toBe(200);
    expect((await operator.post(endpoint).set(headers).send({})).status).toBe(429);
    expect(fetch).toHaveBeenCalledTimes(8);
  } finally { server.close(); }
});
