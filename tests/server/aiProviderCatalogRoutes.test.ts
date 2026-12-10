import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { AI_VAULT_REGISTRY, changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { mutateAiVaultEnvelope } from '../../src/server/storedSecrets';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/admin/ai/providers';
const preview = base + '/preview-revocation';
const web = { 'X-NRCS-Client': 'web' };
const enabled = { AI_PROVIDER_CATALOG_ENABLED: 'true', OPENAI_API_KEY: 'environment-fixture-canary',
  OPENAI_MODEL: 'model-fixture-canary', STORED_SECRETS_KEY: randomBytes(32).toString('hex') };

function ready(result: ReturnType<typeof readAiVaultMetadata>) {
  if (result.kind !== 'ready') throw new Error('Expected fixture vault metadata');
  return result;
}

it('leaves the provider catalog and preview unmounted by default', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    await admin.get(base).expect(404);
    await admin.post(preview).set(web).send({}).expect(404);
    await admin.post(base + '/openai/check').set(web).send({}).expect(200);
  } finally { server.close(); }
});

it('gates enabled catalog and preview on current management scope before reading the vault', async () => {
  const server = await createTestServer(enabled);
  try {
    const api = await loginAgent(server.app, 'producer@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const access = vi.spyOn(server.db, 'getMeta');
    try {
      await request(server.app).get(base).expect(401);
      await api.get(base).expect(403);
      await api.post(preview).set(web).send({}).expect(403);
      await admin.post(preview).send({}).expect(403);
      const settings = server.db.getRow('settings', 'singleton')!;
      const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
      const get = server.db.getRow.bind(server.db);
      let revoked = false;
      const beforeCatalog = vi.spyOn(server.db, 'getRow').mockImplementation((collection, id, ...args) => {
        const result = get(collection, id, ...args);
        if (!revoked && collection === 'settings' && id === settings.id) {
          revoked = true;
          server.db.deleteSession(session.id);
        }
        return result;
      });
      try { await admin.get(base).expect(403); }
      finally { beforeCatalog.mockRestore(); }
      expect(revoked).toBe(true);
      expect(access.mock.calls.some(([key]) => key === AI_VAULT_REGISTRY)).toBe(false);
    } finally { access.mockRestore(); }
  } finally { server.close(); }
});

it('lists only safe provider metadata and previews one exact vault revision without side effects', async () => {
  const server = await createTestServer(enabled);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Fixture must not access any provider'));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: server.db.dbId };
    const grant = () => true as const;
    const start = ready(readAiVaultMetadata(server.db, binding, grant));
    const first = ready(changeAiVault(server.db, binding, grant, {
      action: 'create', provider: 'openai', expectedVersion: start.version, secret: 'first-vault-fixture-canary',
    }));
    const pair = ready(changeAiVault(server.db, binding, grant, {
      action: 'create', provider: 'openai', expectedVersion: first.version, secret: 'second-vault-fixture-canary',
    }));
    const profile = pair.profiles[0];
    const audit = server.db.listCollection('auditLogs');
    const revision = server.db.currentRev();
    const registry = server.db.getMeta(AI_VAULT_REGISTRY);
    const envelope = vi.spyOn(server.db, mutateAiVaultEnvelope);
    const metadata = vi.spyOn(server.db, 'setMeta');
    let priorFingerprint: string | undefined;
    try {
      const listed = await admin.get(base).expect(200);
      expect(listed.headers['cache-control']).toBe('no-store');
      expect(listed.body.data).toMatchObject({ defaultProvider: 'openai', storageEncryption: 'configured',
        managedCredentialsEnabled: false, version: pair.version, profiles: pair.profiles,
      });
      expect(listed.body.data.providers).toHaveLength(7);
      expect(listed.text).not.toMatch(/fixture-canary|apiKey|credentialEnvelope|databaseId/);
      const expected = { profileId: profile.id, expectedVersion: pair.version };
      const reviewed = await admin.post(preview).set(web).send(expected).expect(200);
      expect(reviewed.headers['cache-control']).toBe('no-store');
      priorFingerprint = reviewed.body.data.fingerprint;
      expect(reviewed.body.data).toEqual({
        action: 'revoke', version: pair.version, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
        profile, managedCredentialsEnabled: false,
      });
      expect((await admin.post(preview).set(web).send(expected).expect(200)).body).toEqual(reviewed.body);
      await admin.post(preview).set(web).send({ ...expected, secret: 'unexpected-canary' }).expect(400);
      await admin.post(preview).set(web).send({ ...expected, profileId: randomUUID() }).expect(404);
      await admin.post(base).set(web).send(expected).expect(404);
      expect(metadata).not.toHaveBeenCalled();
      expect(envelope).not.toHaveBeenCalled();
      expect(server.db.getMeta(AI_VAULT_REGISTRY)).toBe(registry);
      expect(server.db.currentRev()).toBe(revision);
      expect(server.db.listCollection('auditLogs')).toEqual(audit);
    } finally { metadata.mockRestore(); envelope.mockRestore(); }

    const rotated = ready(changeAiVault(server.db, binding, grant, {
      action: 'rotate', id: profile.id, expectedVersion: pair.version, secret: 'replacement-vault-fixture-canary',
    }));
    const stale = await admin.post(preview).set(web).send({ profileId: profile.id, expectedVersion: pair.version }).expect(409);
    expect(stale.body.code).toBe('AI_PROVIDER_VERSION_CHANGED');
    const revised = await admin.post(preview).set(web).send({ profileId: profile.id, expectedVersion: rotated.version }).expect(200);
    expect(revised.body.data.profile.revision).toBe(profile.revision + 1);
    expect(revised.body.data.fingerprint).not.toBe(priorFingerprint);
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); server.close(); }
});

it('fails closed when the vault metadata cannot be verified', async () => {
  const server = await createTestServer(enabled);
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    server.db.setMeta(AI_VAULT_REGISTRY, 'synthetic-malformed-registry-canary');
    const unavailable = await admin.get(base).expect(503);
    expect(unavailable.body.code).toBe('AI_PROVIDER_CATALOG_UNAVAILABLE');
    expect(unavailable.text).not.toContain('synthetic-malformed-registry-canary');
    expect(unavailable.headers['cache-control']).toBe('no-store');
  } finally { server.close(); }
});
