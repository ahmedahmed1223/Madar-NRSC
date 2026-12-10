import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const header = { 'X-NRCS-Client': 'web' };
const settingsPath = '/api/v1/admin/ai/google/settings';
const accountPath = '/api/v1/ai/google/account';
const callbackPath = '/api/v1/ai/google/callback';
const credential = {
  projectId: 'madar-test-project', clientId: 'fixture-client.apps.googleusercontent.com',
  clientSecret: 'synthetic-client-secret', enabled: true, model: 'gemini-fixture',
};

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => {
  server = await createTestServer({ APP_URL: 'https://madar.example.test', STORED_SECRETS_KEY: randomBytes(32).toString('hex'),
    OPENAI_API_KEY: 'fixture-api-option' });
});
afterEach(() => { vi.unstubAllGlobals(); server?.close(); });

const login = (name: string) => loginAgent(server.app, name + '@akhbar.tv');
async function configure() {
  const admin = await login('admin');
  const put = await admin.put(settingsPath).set(header).send({ ...credential, expectedRevision: null });
  expect(put.status, put.text).toBe(200);
  return { admin, revision: put.body.revision as string };
}

describe('administrable Google AI connection', () => {
  it('encrypts new secrets, allows editing, protects concurrent edits, and declines other users', async () => {
    const { admin, revision } = await configure();
    const editor = await login('editor');
    expect((await editor.get(settingsPath)).status).toBe(403);
    const { clientSecret, ...safe } = credential;
    const loaded = await admin.get(settingsPath);
    expect(loaded.body).toEqual({ ...safe, revision, redirectUri: 'https://madar.example.test' + callbackPath, hasSecret: true, canSave: true });
    expect(server.db.getMeta('integrations.aiGoogle.settings.v1')).toMatch(/^enc:v1:/);
    expect(loaded.text).not.toContain(clientSecret);
    const updated = await admin.put(settingsPath).set(header).send({ ...safe, enabled: false, expectedRevision: revision });
    expect(updated.body).toMatchObject({ enabled: false, hasSecret: true });
    expect(updated.body.revision).not.toBe(revision);
    expect((await admin.put(settingsPath).set(header).send({ ...safe, expectedRevision: revision })).status).toBe(409);
    expect((await admin.put(settingsPath).set(header).send({
      ...safe, clientId: 'other.apps.googleusercontent.com', expectedRevision: updated.body.revision,
    })).status).toBe(400);
  });

  it('binds the authorization to one session, rejects replay, and runs Gemini only with the explicit Google grant', async () => {
    await configure();
    const producer = await login('producer');
    const producerOtherSession = await login('producer');
    const editor = await login('editor');
    const start = await producer.post(accountPath).set(header).send({ workspace: 'programmes' });
    expect(start.status, start.text).toBe(200);
    const oauth = new URL(start.body.url);
    expect(oauth.origin).toBe('https://accounts.google.com');
    expect(oauth.searchParams.get('code_challenge_method')).toBe('S256');
    const state = oauth.searchParams.get('state')!;
    const callback = callbackPath + '?' + new URLSearchParams({ state, code: 'fixture-auth-code' });
    let revoke = false;
    const fetch = vi.fn(async (url: string, init: RequestInit) => {
      if (url === 'https://oauth2.googleapis.com/token') {
        const body = init.body as URLSearchParams;
        expect(body.get('client_secret')).toBe(credential.clientSecret);
        if (body.get('grant_type') === 'authorization_code') {
          expect(body.get('code')).toBe('fixture-auth-code');
          expect(createHash('sha256').update(body.get('code_verifier')!).digest('base64url')).toBe(oauth.searchParams.get('code_challenge'));
          return Response.json({ access_token: 'initial-fixture', refresh_token: 'fixture-refresh', token_type: 'Bearer',
            scope: 'https://www.googleapis.com/auth/cloud-platform' });
        }
        expect(body.get('refresh_token')).toBe('fixture-refresh');
        return revoke ? Response.json({ error: 'invalid_grant' }, { status: 400 })
          : Response.json({ access_token: 'access-fixture', token_type: 'Bearer' });
      }
      expect(url).toBe('https://aiplatform.googleapis.com/v1/projects/madar-test-project/locations/global/publishers/google/models/gemini-fixture:generateContent');
      expect(new Headers(init.headers).get('Authorization')).toBe('Bearer access-fixture');
      return Response.json({ candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"suggestions":[]}' }] } }] });
    });
    vi.stubGlobal('fetch', fetch);
    expect((await editor.get(callback)).headers.location).toContain('failed');
    expect((await producerOtherSession.get(callback)).headers.location).toContain('failed');
    expect(fetch).not.toHaveBeenCalled();
    expect((await producer.get(callback)).headers.location).toBe('/programmes-preparation?googleAi=linked');
    expect((await producer.get(callback)).headers.location).toContain('failed');
    expect(fetch).toHaveBeenCalledTimes(1);
    const status = (await producer.get('/api/v1/ai/status')).body;
    expect(status.providers.map((p: {id: string}) => p.id)).toEqual(['openai', 'google-account']);
    expect(status.defaultProvider).toBe('openai');
    expect((await editor.get(accountPath)).body.connected).toBe(false);
    const request = { mode: 'QUESTIONS', workspace: 'programmes', provider: 'google-account', content: 'تحضير مقابلة' };
    expect((await producer.post('/api/v1/ai/copilot').set(header).send({ ...request, sensitive: true })).status).toBe(400);
    expect(fetch).toHaveBeenCalledTimes(1);
    const result = await producer.post('/api/v1/ai/copilot').set(header).send(request);
    expect(result.status, result.text).toBe(200);
    expect(fetch).toHaveBeenCalledTimes(3);
    revoke = true;
    expect((await producer.post('/api/v1/ai/copilot').set(header).send(request)).body.code).toBe('AI_GOOGLE_RECONNECT');
    expect((await producer.get(accountPath)).body).toMatchObject({ connected: false, reconnect: true });
    expect((await producer.delete(accountPath).set(header)).status).toBe(200);
    expect((await producer.get(accountPath)).body).toMatchObject({ connected: false, reconnect: false });
    expect((await producer.post('/api/v1/ai/copilot').set(header).send(request)).body.code).toBe('AI_GOOGLE_RECONNECT');
    expect(fetch).toHaveBeenCalledTimes(4);
  });
});
