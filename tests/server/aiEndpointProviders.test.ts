import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { expect, it, vi } from 'vitest';

const wire = vi.hoisted(() => ({ http: vi.fn(), https: vi.fn() }));
vi.mock('node:http', async load => ({ ...(await load<typeof import('node:http')>()), request: wire.http }));
vi.mock('node:https', async load => ({ ...(await load<typeof import('node:https')>()), request: wire.https }));

import { loadConfig } from '../../src/server/config';
import { runCopilot } from '../../src/server/ai';
import { lookupPublicAddress } from '../../src/server/networkDestinations';
import { createTestServer, loginAgent } from '../helpers';

const reasons = '{"suggestions":[{"title":"اقتراح","reason":"بيانات مصطنعة"}]}';
function response(statusCode: number, data: unknown) {
  const fixture = Readable.from([Buffer.from(JSON.stringify(data))]);
  return Object.assign(fixture, { statusCode, headers: { 'content-type': 'application/json' } });
}
function captureRequest(reply: ReturnType<typeof response>) {
  return (_url: URL, _options: object, deliver: (value: ReturnType<typeof response>) => void) => {
    return Object.assign(new EventEmitter(), { end: vi.fn(() => queueMicrotask(() => deliver(reply))) });
  };
}

it.each([
  'http://internal.example', 'https://127.0.0.1', 'https://10.0.0.4',
  'https://169.254.169.254', 'https://[::ffff:127.0.0.1]',
  'https://local.example:8443', 'https://user:pw@safe.example',
  'https://safe.example/api', 'https://safe.example?next=http://localhost',
])('rejects an unsafe or ambiguous server endpoint %s at configuration time', origin => {
  expect(() => loadConfig({ NODE_ENV: 'test', AI_CUSTOM_ORIGIN: origin })).toThrow(/AI_CUSTOM_ORIGIN/);
});

it('requires the exact dedicated Ollama origin and keeps cloud tags disabled', async () => {
  expect(() => loadConfig({ NODE_ENV: 'test', AI_OLLAMA_ORIGIN: 'http://127.0.0.1:11435' })).toThrow(/AI_OLLAMA_ORIGIN/);
  expect(() => loadConfig({ NODE_ENV: 'test', AI_OLLAMA_ORIGIN: 'http://127.0.0.1:11434', OLLAMA_MODEL: 'gemma4:cloud' })).toThrow();
  const config = loadConfig({ NODE_ENV: 'test', AI_OLLAMA_ORIGIN: 'http://127.0.0.1:11434' });
  wire.http.mockReset().mockImplementation(captureRequest(response(200, {
    done: true, done_reason: 'stop', message: { content: reasons }, prompt_eval_count: 2, eval_count: 7,
  })));
  const observeUsage = vi.fn();
  await expect(runCopilot(config, { mode: 'IDEAS', provider: 'ollama', content: 'موضوع' }, undefined, { observeUsage }))
    .resolves.toMatchObject({ type: 'IDEAS' });
  expect(wire.http).toHaveBeenCalledOnce();
  const [url, options] = wire.http.mock.calls[0];
  expect(String(url)).toBe('http://127.0.0.1:11434/api/chat');
  expect(options).toMatchObject({ method: 'POST', agent: false });
  expect(options.headers.Authorization).toBeUndefined();
  expect(observeUsage).toHaveBeenCalledWith(expect.objectContaining({ usage: { input: 2, output: 7 } }));
});

it('connects only to the allowlisted custom host with TLS and blocks redirects and local DNS answers', async () => {
  const config = loadConfig({ NODE_ENV: 'test', AI_CUSTOM_ORIGIN: 'https://models.example.com',
    CUSTOM_AI_API_KEY: 'synthetic-custom-key' });
  wire.https.mockReset().mockImplementation(captureRequest(response(200, {
    choices: [{ finish_reason: 'stop', message: { content: reasons } }],
  })));
  await expect(runCopilot(config, { mode: 'IDEAS', provider: 'custom' })).resolves.toMatchObject({ type: 'IDEAS' });
  expect(wire.https).toHaveBeenCalledOnce();
  const [url, options] = wire.https.mock.calls[0];
  expect(String(url)).toBe('https://models.example.com/v1/chat/completions');
  expect(options).toMatchObject({ method: 'POST', agent: false, lookup: lookupPublicAddress,
    rejectUnauthorized: true, headers: { Authorization: 'Bearer synthetic-custom-key' } });
  await expect(new Promise((resolve, reject) => {
    options.lookup('localhost', { all: true }, err => err ? reject(err) : resolve(undefined));
  })).rejects.toThrow();

  wire.https.mockClear().mockImplementation(captureRequest(response(307, {})));
  await expect(runCopilot(config, { mode: 'IDEAS', provider: 'custom' })).rejects.toThrow('AI_UPSTREAM_ERROR');
  expect(wire.https).toHaveBeenCalledOnce();

  wire.https.mockClear().mockImplementation(captureRequest(response(429, { error: { code: 'insufficient_quota' } })));
  await expect(runCopilot(config, { mode: 'IDEAS', provider: 'custom' })).rejects.toMatchObject({ classification: 'insufficient-credit' });
  expect(wire.https).toHaveBeenCalledOnce();
});

it('requires an explicit provisioned provider choice and preserves the secure origin on the production route', async () => {
  const server = await createTestServer({ AI_CUSTOM_ORIGIN: 'https://models.example.com',
    STORED_SECRETS_KEY: 'ab'.repeat(32), AI_PROVIDER_CATALOG_ENABLED: 'true' });
  wire.https.mockReset().mockImplementation(captureRequest(response(200, {
    choices: [{ finish_reason: 'stop', message: { content: reasons } }],
  })));
  const headers = { 'X-NRCS-Client': 'web' };
  try {
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const catalog = await admin.get('/api/v1/admin/ai/providers').expect(200);
    expect(catalog.body.data.providers).toContainEqual(expect.objectContaining({ id: 'custom', endpointProvisioned: true }));
    expect(catalog.text).not.toContain('models.example.com');
    const secret = 'synthetic-custom-vault-key';
    const registry = '/api/v1/admin/ai/providers';
    const selection = { action: 'create', provider: 'custom', purpose: 'copilot', scopes: ['newsroom'],
      name: 'Custom fixture', selected: true, expectedVersion: catalog.body.data.version };
    const preview = (await admin.post(registry + '/preview-credential').set(headers).send(selection).expect(200)).body.data;
    const created = await admin.post(registry + '/apply-credential').set(headers).send({ ...selection,
      review: preview.review, fingerprint: preview.fingerprint, secret,
    }).expect(200);
    expect(created.text).not.toContain(secret);
    const submit = (fields: object) => producer.post('/api/v1/ai/copilot').set(headers).send({ mode: 'IDEAS', content: 'موضوع وهمي', ...fields });
    await submit({}).expect(503);
    await submit({ provider: 'custom', endpoint: 'https://untrusted.example.com' }).expect(400);
    await submit({ provider: 'custom', headers: { Authorization: 'untrusted' } }).expect(400);
    expect(wire.https).not.toHaveBeenCalled();
    await submit({ provider: 'custom' }).expect(200);
    expect(wire.https).toHaveBeenCalledOnce();
    const [url, options] = wire.https.mock.calls[0];
    expect(String(url)).toBe('https://models.example.com/v1/chat/completions');
    expect(options.headers.Authorization).toBe('Bearer ' + secret);
    await submit({ provider: 'custom', workspace: 'programmes' }).expect(503)
      .expect(res => expect(res.body.code).toBe('AI_CREDENTIAL_UNAVAILABLE'));
    expect(wire.https).toHaveBeenCalledOnce();
  } finally { server.close(); }
});

it('does not configure custom providers with a key alone', async () => {
  const config = loadConfig({ NODE_ENV: 'test', CUSTOM_AI_API_KEY: 'synthetic-custom-key' });
  await expect(runCopilot(config, { mode: 'IDEAS', provider: 'custom' })).rejects.toThrow('AI_NOT_CONFIGURED');
});
