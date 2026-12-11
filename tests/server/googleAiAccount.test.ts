import { createHash, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { reserveAiMonetaryBudget, settleAiMonetaryBudget } from '../../src/server/aiMonetaryBudget';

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
  const intent = { projectId: credential.projectId, clientId: credential.clientId, model: credential.model,
    enabled: credential.enabled, expectedRevision: null, replaceSecret: true };
  const review = await admin.post(settingsPath + '/review').set(header).send(intent);
  expect(review.status, review.text).toBe(200);
  const put = await admin.put(settingsPath).set(header).send({ ...credential, expectedRevision: null,
    replaceSecret: true, review: review.body.data.review });
  expect(put.status, put.text).toBe(200);
  return { admin, revision: put.body.revision as string };
}

describe('administrable Google AI connection', () => {
  it('requires an administrator preview bound to the current session and setting revision before saving', async () => {
    const { admin, revision } = await configure();
    const editor = await login('editor');
    const { clientSecret: _secret, ...safe } = credential;
    const change = { ...safe, enabled: false, expectedRevision: revision, replaceSecret: false };
    const metaKey = 'integrations.aiGoogle.settings.v1';
    const before = server.db.getMeta(metaKey);
    const preview = await admin.post(settingsPath + '/review').set(header).send(change).expect(200);
    const staleIntent = { ...change, model: 'gemini-stale-fixture' };
    const stalePreview = await admin.post(settingsPath + '/review').set(header).send(staleIntent).expect(200);
    expect(preview.body.data).toMatchObject({ ...safe, enabled: false, expectedRevision: revision, replaceSecret: false,
      review: { expiresAt: expect.any(Number), nonce: expect.any(String), proof: expect.any(String) },
    });
    expect(preview.text).not.toContain(credential.clientSecret);
    expect(server.db.getMeta(metaKey)).toBe(before);

    expect((await editor.post(settingsPath + '/review').set(header).send(change)).status).toBe(403);
    expect((await editor.put(settingsPath).set(header).send({ ...change, review: preview.body.data.review })).status).toBe(403);

    const changed = await admin.put(settingsPath).set(header).send({
      ...change, review: preview.body.data.review,
    }).expect(200);
    expect(changed.body.enabled).toBe(false);
    expect(changed.body.revision).not.toBe(revision);
    const stale = await admin.put(settingsPath).set(header).send({ ...staleIntent, review: stalePreview.body.data.review }).expect(409);
    expect(stale.body.code).toBe('AI_GOOGLE_SETTINGS_CHANGED');
    const replay = await admin.put(settingsPath).set(header).send({ ...change, review: preview.body.data.review }).expect(409);
    expect(replay.body.code).toBe('AI_GOOGLE_SETTINGS_REVIEW_INVALID');
  });

  it('encrypts new secrets, allows editing, protects concurrent edits, and declines other users', async () => {
    const { admin, revision } = await configure();
    const editor = await login('editor');
    expect((await editor.get(settingsPath)).status).toBe(403);
    const { clientSecret, ...safe } = credential;
    const loaded = await admin.get(settingsPath);
    expect(loaded.body).toEqual({ ...safe, revision, redirectUri: 'https://madar.example.test' + callbackPath, hasSecret: true, canSave: true });
    expect(server.db.getMeta('integrations.aiGoogle.settings.v1')).toMatch(/^enc:v1:/);
    expect(loaded.text).not.toContain(clientSecret);
    const intent = { ...safe, enabled: false, expectedRevision: revision, replaceSecret: false };
    const review = await admin.post(settingsPath + '/review').set(header).send(intent).expect(200);
    const updated = await admin.put(settingsPath).set(header).send({ ...intent, review: review.body.data.review });
    expect(updated.body).toMatchObject({ enabled: false, hasSecret: true });
    expect(updated.body.revision).not.toBe(revision);
    expect((await admin.put(settingsPath).set(header).send({ ...intent, review: review.body.data.review })).status).toBe(409);
    expect((await admin.put(settingsPath).set(header).send({ ...safe, expectedRevision: revision })).status).toBe(409);
    await admin.post(settingsPath + '/review').set(header).send({
      ...safe, clientId: 'other.apps.googleusercontent.com', expectedRevision: updated.body.revision, replaceSecret: false,
    }).expect(400);
  });

  it('does not grant provider administration to a delegated role with system.settings override', async () => {
    const { admin, revision } = await configure();
    const manager = await login('editor');
    const managerRow = server.db.getRow('users', 'usr-2')!;
    server.db.writeRow('users', managerRow.id, { ...managerRow.d, role: 'GENERAL_MANAGER', customRoleId: undefined,
      stationId: 'gaza', managedStationIds: ['gaza'], customPermissions: ['system.settings'] }, managerRow.p, null);
    const intended = { projectId: credential.projectId, clientId: credential.clientId, model: credential.model,
      enabled: false, expectedRevision: revision, replaceSecret: false };
    const review = await admin.post(settingsPath + '/review').set(header).send(intended).expect(200);
    const before = server.db.getMeta('integrations.aiGoogle.settings.v1');
    await manager.get(settingsPath).expect(403);
    await manager.post(settingsPath + '/review').set(header).send(intended).expect(403);
    await manager.put(settingsPath).set(header).send({ ...intended, review: review.body.data.review }).expect(403);
    expect(server.db.getMeta('integrations.aiGoogle.settings.v1')).toBe(before);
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

it.each(['new UTC window', 'shared budget breach'])('blocks Gemini dispatch if OAuth refresh crosses a %s', async (scenario) => {
  const now = Date.parse('2027-01-11T23:59:58Z');
  vi.setSystemTime(now);
  try {
    const { admin } = await configure();
    const producer = await login('producer');
    const start = await producer.post(accountPath).set(header).send({ workspace: 'programmes' }).expect(200);
    const state = new URL(start.body.url).searchParams.get('state')!;
    const limits = { USD: { daily: '2', monthly: '3' } };
    const serviceSettings = '/api/v1/admin/ai/service-settings';
    const initial = (await admin.get(serviceSettings).expect(200)).body.data;
    await admin.put(serviceSettings).set(header).send({ expectedVersion: initial.version, values: {
      ...initial.values, monetaryBudgets: limits, textTariffs: [{
        provider: 'gemini', modelId: credential.model, currency: 'USD', priceRef: 'fixture-gemini',
        pricedAt: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
        inputPerMillion: '2', outputPerMillion: '8', maxChargePerAttempt: '0.40',
      }],
    } }).expect(200);

    const generate = vi.fn(() => Response.json({
      candidates: [{ finishReason: 'STOP', content: { parts: [{ text: '{"suggestions":[]}' }] } }],
    }));
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      if (url.startsWith('https://aiplatform.googleapis.com/')) return generate();
      expect(url).toBe('https://oauth2.googleapis.com/token');
      const body = init.body as URLSearchParams;
      if (body.get('grant_type') === 'authorization_code') {
        return Response.json({ access_token: 'initial-fixture', refresh_token: 'fixture-refresh', token_type: 'Bearer',
          scope: 'https://www.googleapis.com/auth/cloud-platform' });
      }

      expect(body.get('grant_type')).toBe('refresh_token');
      if (scenario === 'new UTC window') {
        vi.setSystemTime(now + 3000);
      } else {
        const other = { provider: 'openai', modelId: 'fixture-model', currency: 'USD', maximum: '0.40',
          priceRef: 'other-tariff', pricedAt: now - 1, at: now } as const;
        server.db.transaction(() => {
          reserveAiMonetaryBudget(server.db, limits, other, now);
          settleAiMonetaryBudget(server.db, other, { kind: 'actual', amount: '0.41', currency: 'USD' });
        });
      }
      return Response.json({ access_token: 'fixture-access', token_type: 'Bearer' });
    }));
    await producer.get(callbackPath + '?' + new URLSearchParams({ state, code: 'fixture-code' })).expect(303);
    const result = await producer.post('/api/v1/ai/copilot').set(header).send({
      mode: 'QUESTIONS', workspace: 'programmes', provider: 'google-account', content: 'تحضير مقابلة',
    });
    expect(result.status, result.text).toBe(503);
    expect(result.body.code).toBe('AI_COST_UNVERIFIED');
    expect(generate).not.toHaveBeenCalled();
  } finally {
    vi.useRealTimers();
  }
});
