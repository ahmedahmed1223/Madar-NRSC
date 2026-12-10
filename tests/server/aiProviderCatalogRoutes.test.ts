import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { AI_VAULT_REGISTRY, changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { mutateAiVaultEnvelope } from '../../src/server/storedSecrets';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/admin/ai/providers';
const preview = base + '/preview-revocation';
const apply = base + '/apply-revocation';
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
    expect((await admin.get('/api/v1/admin/runtime').expect(200)).body.data).not.toHaveProperty('aiProviderCatalogAvailable');
    await admin.get(base).expect(404);
    await admin.post(preview).set(web).send({}).expect(404);
    await admin.post(apply).set(web).send({}).expect(404);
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
      expect((await admin.get('/api/v1/admin/runtime').expect(200)).body.data.aiProviderCatalogAvailable).toBe(true);
      await api.get('/api/v1/admin/runtime').expect(403);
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
        review: { expiresAt: expect.any(Number), proof: expect.stringMatching(/^[a-f0-9]{64}$/) },
      });
      expect((await admin.post(preview).set(web).send(expected).expect(200)).body.data.fingerprint).toBe(priorFingerprint);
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

it('executes the signed review for one profile with current permission and audits the CAS exactly once', async () => {
  const server = await createTestServer(enabled);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Fixture must not access any provider'));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const otherSession = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const binding = { userId: session.userId, sessionId: session.id, databaseId: server.db.dbId };
    const grant = () => true as const;
    const start = ready(readAiVaultMetadata(server.db, binding, grant));
    const first = ready(changeAiVault(server.db, binding, grant, {
      action: 'create', provider: 'openai', expectedVersion: start.version, secret: 'revoked-vault-fixture-canary',
    }));
    const pair = ready(changeAiVault(server.db, binding, grant, {
      action: 'create', provider: 'gemini', expectedVersion: first.version, secret: 'sibling-vault-fixture-canary',
    }));
    const [profile, sibling] = pair.profiles;
    const expected = { profileId: profile.id, expectedVersion: pair.version };
    const original = await admin.post(preview).set(web).send(expected).expect(200);
    const reviewed = { ...expected, fingerprint: original.body.data.fingerprint, review: original.body.data.review };

    await request(server.app).post(apply).set(web).send(reviewed).expect(401);
    await producer.post(apply).set(web).send(reviewed).expect(403);
    await admin.post(apply).send(reviewed).expect(403);
    const actor = server.db.getRow('users', session.userId)!;
    server.db.writeRow('users', actor.id, { ...actor.d, role: 'EDITOR' }, actor.p, null);
    try {
      await admin.post(apply).set(web).send(reviewed).expect(403);
    } finally { server.db.writeRow('users', actor.id, actor.d, actor.p, null); }
    await admin.post(apply).set(web).send({ ...reviewed, secret: 'unexpected-fixture-canary' }).expect(400);
    await otherSession.post(apply).set(web).send(reviewed).expect(409).expect(res => {
      expect(res.body.code).toBe('AI_PROVIDER_REVIEW_INVALID');
    });
    for (const tampered of [{ ...reviewed, profileId: sibling.id }, { ...reviewed, fingerprint: '0'.repeat(64) },
      { ...reviewed, review: { ...reviewed.review, expiresAt: reviewed.review.expiresAt + 1000 } }]) {
      await admin.post(apply).set(web).send(tampered).expect(409).expect(res => {
        expect(res.body.code).toBe('AI_PROVIDER_REVIEW_INVALID');
      });
    }

    const clock = vi.spyOn(Date, 'now').mockReturnValue(reviewed.review.expiresAt);
    try {
      await admin.post(apply).set(web).send(reviewed).expect(409).expect(res => {
        expect(res.body.code).toBe('AI_PROVIDER_REVIEW_EXPIRED');
      });
    } finally { clock.mockRestore(); }

    const time = vi.spyOn(Date, 'now');
    const lock = server.db.lockMeta.bind(server.db);
    const afterLock = vi.spyOn(server.db, 'lockMeta').mockImplementation((key, value) => {
      const result = lock(key, value);
      if (key === AI_VAULT_REGISTRY) time.mockReturnValue(reviewed.review.expiresAt);
      return result;
    });
    try {
      await admin.post(apply).set(web).send(reviewed).expect(409).expect(res => {
        expect(res.body.code).toBe('AI_PROVIDER_REVIEW_EXPIRED');
      });
      expect(afterLock.mock.calls.some(([key]) => key === AI_VAULT_REGISTRY)).toBe(true);
    } finally { afterLock.mockRestore(); time.mockRestore(); }
    expect(ready(readAiVaultMetadata(server.db, binding, grant))).toEqual(pair);

    const rotated = ready(changeAiVault(server.db, binding, grant, {
      action: 'rotate', id: profile.id, expectedVersion: pair.version, secret: 'rotated-vault-fixture-canary',
    }));
    await admin.post(apply).set(web).send(reviewed).expect(409).expect(res => {
      expect(res.body.code).toBe('AI_PROVIDER_VERSION_CHANGED');
    });
    const expectedNew = { profileId: profile.id, expectedVersion: rotated.version };
    const fresh = (await admin.post(preview).set(web).send(expectedNew).expect(200)).body.data;
    const final = { ...expectedNew, fingerprint: fresh.fingerprint, review: fresh.review };

    const responses = await Promise.all([
      admin.post(apply).set(web).send(final), admin.post(apply).set(web).send(final),
    ]);
    expect(responses.map(response => response.status).sort()).toEqual([200, 409]);
    expect(responses.find(response => response.status === 409)?.body.code).toBe('AI_PROVIDER_VERSION_CHANGED');
    const applied = responses.find(response => response.status === 200)!;
    expect(applied.headers['cache-control']).toBe('no-store');
    expect(applied.body.data).toEqual({
      action: 'revoke', version: expect.stringMatching(/^[a-f0-9]{64}$/),
      profile: { ...profile, state: 'revoked', revision: profile.revision + 2, updatedAt: expect.any(String) },
      managedCredentialsEnabled: false,
    });
    expect(applied.body.data.version).not.toBe(rotated.version);
    expect(applied.text).not.toMatch(/fixture-canary|proof|apiKey|credentialEnvelope|databaseId/);
    const after = ready(readAiVaultMetadata(server.db, binding, grant));
    expect(after.profiles).toEqual([applied.body.data.profile, sibling]);
    await admin.post(apply).set(web).send(final).expect(409).expect(res => {
      expect(res.body.code).toBe('AI_PROVIDER_VERSION_CHANGED');
    });
    const audit = server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_CREDENTIAL_REVOKE');
    expect(audit).toHaveLength(1);
    expect(audit[0].d).toMatchObject({ userId: session.userId, targetEntity: 'aiCredentialProfile', targetId: profile.id });
    expect(JSON.stringify(audit)).not.toMatch(/fixture-canary|credentialEnvelope/);
    expect(JSON.stringify(audit)).not.toContain(fresh.review.proof);
    // Rotation validates the remaining active profile against the same encrypted envelope.
    const intact = ready(changeAiVault(server.db, binding, grant, {
      action: 'rotate', id: sibling.id, expectedVersion: after.version, secret: 'replacement-sibling-fixture-canary',
    }));
    expect(intact.profiles[0]).toEqual(after.profiles[0]);
    expect(intact.profiles[1]).toMatchObject({id: sibling.id, state: 'active', revision: sibling.revision + 1});
    expect(fetch).not.toHaveBeenCalled();
  } finally { fetch.mockRestore(); server.close(); }
});
