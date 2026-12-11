import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { AI_VAULT_REGISTRY, changeAiVault, readAiVaultMetadata, getAiVaultPin } from '../../src/server/aiCredentialVault';
import { buildAuthContext } from '../../src/server/auth';
import { inspectAiProviderCatalog } from '../../src/server/aiProviderAdminCatalog';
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
    await admin.post(base + '/preview-credential').set(web).send({}).expect(404);
    await admin.post(base + '/apply-credential').set(web).send({}).expect(404);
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

it('does not expose provider administration to a delegated manager granted system.settings', async () => {
  const server = await createTestServer(enabled);
  try {
    const manager = await loginAgent(server.app, 'editor@akhbar.tv');
    const editor = server.db.getRow('users', 'usr-2')!;
    server.db.writeRow('users', editor.id, { ...editor.d, role: 'GENERAL_MANAGER', customRoleId: undefined,
      stationId: 'gaza', managedStationIds: ['gaza'], customPermissions: ['system.settings'] }, editor.p, null);
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === editor.id)!;
    const delegated = buildAuthContext(server.db, server.db.getRow('users', editor.id)!.d, session.id);
    expect(delegated.can('system.settings')).toBe(true);
    expect(inspectAiProviderCatalog(delegated, server.config, server.db).kind).toBe('forbidden');
    const access = vi.spyOn(server.db, 'getMeta');
    const version = '0'.repeat(64);
    const expected = { action: 'create', provider: 'openai', expectedVersion: version };
    const proof = { fingerprint: version, review: { expiresAt: Date.now() + 60_000, proof: version } };
    expect((await manager.get('/api/v1/admin/runtime').expect(200)).body.data).not.toHaveProperty('aiProviderCatalogAvailable');
    const catalog = await manager.get(base);
    expect(catalog.status, catalog.text).toBe(403);
    await manager.post(base + '/preview-credential').set(web).send(expected).expect(403);
    await manager.post(base + '/apply-credential').set(web).send({ ...expected, ...proof, secret: 'synthetic-manager-secret' }).expect(403);
    expect(access.mock.calls.some(([key]) => key === AI_VAULT_REGISTRY)).toBe(false);
    access.mockRestore();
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

it('pauses and resumes one encrypted connection without choosing it or another key implicitly', async () => {
  const server = await createTestServer(enabled);
  const fetch = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Credential changes cannot contact providers'));
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: server.db.dbId };
    const grant = () => true as const;
    const start = ready(readAiVaultMetadata(server.db, binding, grant));
    const first = ready(changeAiVault(server.db, binding, grant, {
      action: 'create', provider: 'openai', expectedVersion: start.version, secret: 'first-paused-fixture', selected: true,
    }));
    const pair = ready(changeAiVault(server.db, binding, grant, {
      action: 'create', provider: 'openai', expectedVersion: first.version, secret: 'independent-fixture',
    }));
    const [active, other] = pair.profiles;
    const change = async (action: 'pause' | 'resume', expectedVersion: string) => {
      const body = { action, profileId: active.id, expectedVersion };
      const review = (await admin.post(base + '/preview-state').set(web).send(body).expect(200)).body.data;
      return (await admin.post(base + '/apply-state').set(web)
        .send({ ...body, fingerprint: review.fingerprint, review: review.review }).expect(200)).body.data;
    };
    expect(getAiVaultPin(server.db, 'openai', 'copilot', 'newsroom')?.profileId).toBe(active.id);
    const paused = await change('pause', pair.version);
    expect(paused.profile.state).toBe('paused');
    expect(paused.selected['openai:copilot']).toBeNull();
    expect(getAiVaultPin(server.db, 'openai', 'copilot', 'newsroom', active.id)).toBeUndefined();
    const resumed = await change('resume', paused.version);
    expect(resumed.profile.state).toBe('active');
    expect(resumed.selected['openai:copilot']).toBeNull();
    expect(ready(readAiVaultMetadata(server.db, binding, grant)).profiles[1]).toEqual(other);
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

it('reviews purpose and scope selection for named references and refuses cross-purpose use', async () => {
  const server = await createTestServer(enabled);
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId:session.userId,sessionId:session.id,databaseId:server.db.dbId };
    const grant=()=>true as const;
    const initial=ready(readAiVaultMetadata(server.db,binding,grant));
    const first=ready(changeAiVault(server.db,binding,grant,{action:'create',provider:'openai',name:'مساعد الأخبار',purpose:'copilot',scopes:['newsroom'],selected:false,
      expectedVersion:initial.version,secret:'newsroom-reference-synthetic-secret'}));
    const second=ready(changeAiVault(server.db,binding,grant,{action:'create',provider:'openai',name:'فحص OpenAI',purpose:'provider-check',scopes:['system-admin'],selected:false,
      expectedVersion:first.version,secret:'check-reference-synthetic-secret'}));
    const [copilot,check]=second.profiles;
    const profileRoute=base+'/preview-configuration';
    const applyRoute=base+'/apply-configuration';
    const input={action:'configure',profileId:copilot.id,expectedVersion:second.version,name:copilot.name,purpose:copilot.purpose,scopes:['programmes'],selected:true};
    const review=(await admin.post(profileRoute).set(web).send(input).expect(200)).body.data;
    const changed=await admin.post(applyRoute).set(web).send({...input,fingerprint:review.fingerprint,review:review.review}).expect(200);
    expect(changed.body.data.profile).toMatchObject({id:copilot.id,name:'مساعد الأخبار',purpose:'copilot',scopes:['programmes']});
    expect(changed.body.data.selected['openai:copilot']).toBe(copilot.id);
    expect(getAiVaultPin(server.db,'openai','copilot','newsroom')).toBeUndefined();
    expect(getAiVaultPin(server.db,'openai','copilot','programmes')?.profileId).toBe(copilot.id);
    expect(getAiVaultPin(server.db,'openai','provider-check','system-admin')).toBeUndefined();

    const latest=ready(readAiVaultMetadata(server.db,binding,grant));
    const selectedCheck={action:'configure',profileId:check.id,expectedVersion:latest.version,name:check.name,purpose:check.purpose,scopes:check.scopes,selected:true};
    const checkReview=(await admin.post(profileRoute).set(web).send(selectedCheck).expect(200)).body.data;
    const applied=await admin.post(applyRoute).set(web).send({...selectedCheck,fingerprint:checkReview.fingerprint,review:checkReview.review}).expect(200);
    expect(applied.body.data.selected).toMatchObject({'openai:copilot':copilot.id,'openai:provider-check':check.id});
    expect(getAiVaultPin(server.db,'openai','provider-check','system-admin')?.profileId).toBe(check.id);
    expect(getAiVaultPin(server.db,'openai','provider-check','newsroom')).toBeUndefined();
    const listed=await admin.get(base).expect(200);
    expect(listed.text).not.toMatch(/newsroom-reference-synthetic-secret|check-reference-synthetic-secret/);
  } finally { server.close(); }
});

it('creates a named scoped reference only after the matching review is confirmed',async()=>{
  const server=await createTestServer(enabled);
  try{
    const admin=await loginAgent(server.app,'admin@akhbar.tv');
    const startResponse=await admin.get(base);
    if(startResponse.status!==200)throw new Error('catalog read failed: '+startResponse.text);
    const start=startResponse.body.data;
    const input={action:'create',provider:'gemini',name:'مساعد البرامج',purpose:'copilot',scopes:['programmes'],selected:true,expectedVersion:start.version};
    const previewResponse=await admin.post(base+'/preview-credential').set(web).send(input).expect(200);
    expect(previewResponse.body.data).toMatchObject({action:'create',provider:'gemini',version:start.version});
    expect(previewResponse.text).not.toMatch(/fixture-canary|apiKey|secret/i);
    const saved=await admin.post(base+'/apply-credential').set(web).send({...input,fingerprint:previewResponse.body.data.fingerprint,
      review:previewResponse.body.data.review,secret:'synthetic-programmes-reference-secret'}).expect(200);
    expect(saved.body.data.profile).toMatchObject({provider:'gemini',name:'مساعد البرامج',purpose:'copilot',scopes:['programmes'],revision:1,state:'active'});
    expect(saved.body.data.selected['gemini:copilot']).toBe(saved.body.data.profile.id);
    expect(saved.text).not.toContain('synthetic-programmes-reference-secret');
    expect(server.db.listCollection('auditLogs').filter(row=>row.d.targetId===saved.body.data.profile.id)
      .map(row=>row.d.actionType)).toEqual(['AI_CREDENTIAL_CREATE']);
    await admin.post(base+'/apply-credential').set(web).send({...input,scopes:['newsroom'],fingerprint:previewResponse.body.data.fingerprint,
      review:previewResponse.body.data.review,secret:'synthetic-other-reference-secret'}).expect(409);
    expect(getAiVaultPin(server.db,'gemini','copilot','programmes')?.profileId).toBe(saved.body.data.profile.id);
    expect(getAiVaultPin(server.db,'gemini','copilot','newsroom')).toBeUndefined();
  }finally{server.close();}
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
    expect(applied.body.data).toMatchObject({
      action: 'revoke', version: expect.stringMatching(/^[a-f0-9]{64}$/),
      profile: { ...profile, state: 'revoked', revision: profile.revision + 2, updatedAt: expect.any(String) },
      selected:{},managedCredentialsEnabled: false,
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

it('creates and rotates an encrypted reference only after an action-bound review', async () => {
  const server = await createTestServer(enabled);
  const outbound = vi.spyOn(globalThis, 'fetch').mockRejectedValue(Error('Fixture must not access any provider'));
  const previewCredential = base + '/preview-credential';
  const applyCredential = base + '/apply-credential';
  const firstSecret = 'synthetic-initial-vault-credential';
  const nextSecret = 'synthetic-replacement-vault-credential';
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const producer = await loginAgent(server.app, 'producer@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    expect(server.db.dbId).toBeTruthy();
    const initial = (await admin.get(base).expect(200)).body.data.version;
    const create = { action: 'create', provider: 'openrouter', expectedVersion: initial };
    await producer.post(previewCredential).set(web).send(create).expect(403);
    await admin.post(previewCredential).set(web).send({ ...create, provider: 'not-supported' }).expect(400);
    await admin.post(previewCredential).set(web).send({ ...create, provider: 'ollama' }).expect(400);
    await admin.post(previewCredential).set(web).send({ ...create, secret: firstSecret }).expect(400);
    const reviewed = await admin.post(previewCredential).set(web).send(create).expect(200);
    expect(reviewed.headers['cache-control']).toBe('no-store');
    expect(reviewed.body.data).toMatchObject({ action: 'create', provider: 'openrouter', version: initial });
    expect(reviewed.body.data).not.toHaveProperty('profile');
    expect(server.db.getMeta(AI_VAULT_REGISTRY)).toBeNull();
    const { review, fingerprint } = reviewed.body.data;
    const input = { ...create, review, fingerprint, secret: firstSecret };
    await admin.post(applyCredential).send(input).expect(403);
    await admin.post(applyCredential).set(web).send({ ...input, provider: 'openai' }).expect(409);
    await admin.post(applyCredential).set(web).send({ ...input, secret: 'bad key' }).expect(400);
    const created = await admin.post(applyCredential).set(web).send(input).expect(200);
    expect(created.headers['cache-control']).toBe('no-store');
    expect(created.body.data.profile).toMatchObject({ provider: 'openrouter', revision: 1, state: 'active' });
    await admin.post(applyCredential).set(web).send(input).expect(409);
    const { profile, version } = created.body.data;
    const rotation = { action: 'rotate', profileId: profile.id, expectedVersion: version };
    const edit = (await admin.post(previewCredential).set(web).send(rotation).expect(200)).body.data;
    expect(edit.profile).toEqual(profile);
    const revisedInput = { ...rotation, review: edit.review, fingerprint: edit.fingerprint, secret: nextSecret };
    await admin.post(applyCredential).set(web).send({ ...revisedInput, review, fingerprint }).expect(409);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(edit.review.expiresAt);
    try {
      await admin.post(applyCredential).set(web).send(revisedInput).expect(409).expect(res => {
        expect(res.body.code).toBe('AI_PROVIDER_REVIEW_EXPIRED');
      });
    } finally { clock.mockRestore(); }
    let replaced = false;
    const mutateEnvelope = server.db[mutateAiVaultEnvelope].bind(server.db);
    const encrypted = vi.spyOn(server.db, mutateAiVaultEnvelope).mockImplementation(mutate => mutateEnvelope(plain => {
      const next = mutate(plain);
      replaced = JSON.parse(plain!).secrets[profile.id] === firstSecret && JSON.parse(next).secrets[profile.id] === nextSecret;
      return next;
    }));
    const rotated = await Promise.resolve(admin.post(applyCredential).set(web).send(revisedInput).expect(200)).finally(() => encrypted.mockRestore());
    expect(replaced).toBe(true);
    expect(rotated.body.data.profile).toMatchObject({ ...profile, revision: 2, updatedAt: expect.any(String) });
    const catalog = await admin.get(base).expect(200);
    const audit = server.db.listCollection('auditLogs').filter(row => ['AI_CREDENTIAL_CREATE', 'AI_CREDENTIAL_ROTATE'].includes(row.d.actionType));
    expect(audit).toHaveLength(2);
    for (const row of audit) expect(row.d).toMatchObject({ userId: session.userId, targetId: profile.id });
    const projected = [created.text, rotated.text, catalog.text, JSON.stringify(audit), server.db.getMeta(AI_VAULT_REGISTRY)].join('');
    expect(projected.includes(firstSecret) || projected.includes(nextSecret)).toBe(false);
    expect(outbound).not.toHaveBeenCalled();
  } finally { outbound.mockRestore(); server.close(); }
});
