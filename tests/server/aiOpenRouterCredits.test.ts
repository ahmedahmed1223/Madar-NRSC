import { randomBytes } from 'node:crypto';
import { afterEach, expect, it, vi } from 'vitest';
import { readOpenRouterCredits } from '../../src/server/aiOpenRouterCredits';
import { changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { createTestServer, loginAgent } from '../helpers';

const path = '/api/v1/admin/ai/providers/openrouter/credits';
const csrf = { 'X-NRCS-Client': 'web' };

afterEach(() => vi.unstubAllGlobals());

it('returns the provider’s account credits with an exact decimal balance', async () => {
  const outbound = vi.fn(async () => Response.json({
    data: { total_credits: 10.1, total_usage: 11.2, label: 'private-account-information' },
  }));
  vi.stubGlobal('fetch', outbound);
  expect(await readOpenRouterCredits('synthetic-management-key')).toEqual({
    provider: 'openrouter', state: 'available', currency: 'USD', purchased: '10.1', used: '11.2', remaining: '-1.1',
  });
  expect(outbound).toHaveBeenCalledExactlyOnceWith('https://openrouter.ai/api/v1/credits', expect.objectContaining({
    method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer synthetic-management-key', Accept: 'application/json' },
  }));
});

it('does not report a balance or infer unrelated limits when billing scope is missing', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('private', { status: 403 })));
  expect(await readOpenRouterCredits('synthetic-inference-only-key')).toEqual({ provider: 'openrouter', state: 'authentication-failed' });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({ data: { limit_remaining: 88 } })));
  expect(await readOpenRouterCredits('synthetic-inference-only-key')).toEqual({ provider: 'openrouter', state: 'unavailable' });
});

it('requires its own reviewed system admin binding and never falls back to the inference key', async () => {
  const server = await createTestServer({
    AI_OPENROUTER_CONNECTION_CHECK_ENABLED: 'true', STORED_SECRETS_KEY: randomBytes(32).toString('hex'),
    OPENROUTER_API_KEY: 'synthetic-ordinary-inference-key',
  });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const outbound = vi.fn(async () => Response.json({ data: { total_credits: 100.5, total_usage: 25.75 } }));
    vi.stubGlobal('fetch', outbound);
    await admin.post(path + '-review').set(csrf).send({}).expect(503);
    await admin.post(path).set(csrf).send({}).expect(503);
    expect(outbound).not.toHaveBeenCalled();

    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: server.db.dbId };
    const initial = readAiVaultMetadata(server.db, binding, () => true);
    if (initial.kind !== 'ready') throw new Error('Test vault unavailable');
    const installed = changeAiVault(server.db, binding, () => true, {
      action: 'create', provider: 'openrouter', name: 'مرجع قراءة الرصيد', purpose: 'provider-check',
      scopes: ['system-admin'], selected: true, expectedVersion: initial.version, secret: 'synthetic-reviewed-billing-key',
    });
    if (installed.kind !== 'ready') throw new Error('Test profile unavailable');

    const models = await admin.post('/api/v1/admin/ai/providers/openrouter/models-review').set(csrf).send({}).expect(200);
    await admin.post(path).set(csrf).send({ review: models.body.data.review }).expect(409);
    const { body: { data } } = await admin.post(path + '-review').set(csrf).send({}).expect(200);
    expect(data.capability).toBe('account-credits');
    expect(outbound).not.toHaveBeenCalled();
    const confirmed = await admin.post(path).set(csrf).send({ review: data.review }).expect(200);
    expect(confirmed.body.data.remaining).toBe('74.75');
    expect(outbound).toHaveBeenCalledExactlyOnceWith('https://openrouter.ai/api/v1/credits', expect.objectContaining({
      headers: { Authorization: 'Bearer synthetic-reviewed-billing-key', Accept: 'application/json' },
    }));
  } finally {
    server.close();
  }
});
