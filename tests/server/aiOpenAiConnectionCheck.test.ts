import { randomBytes } from 'node:crypto';
import { changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { createApp } from '../../src/server/app';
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

it('does not treat a legacy environment-selected copilot reference as provider-check authorization',async()=>{
  const server=await createTestServer({STORED_SECRETS_KEY:randomBytes(32).toString('hex'),OPENAI_API_KEY:'synthetic-env-probe-must-not-run',
    AI_OPENAI_CONNECTION_CHECK_ENABLED:'true'});
  const outbound=vi.fn(async()=>Response.json({object:'model',id:model}));
  vi.stubGlobal('fetch',outbound);
  try{
    await loginAgent(server.app,'admin@akhbar.tv');
    const session=server.db.listSessions(new Date().toISOString()).find(item=>item.userId==='usr-1')!;
    const binding={userId:session.userId,sessionId:session.id,databaseId:server.db.dbId};
    const initial=readAiVaultMetadata(server.db,binding,()=>true);
    if(initial.kind!=='ready')throw new Error('Test vault unavailable');
    const copilot=changeAiVault(server.db,binding,()=>true,{action:'create',provider:'openai',name:'مساعد الأخبار',purpose:'copilot',scopes:['newsroom'],selected:true,
      expectedVersion:initial.version,secret:'synthetic-copilot-only-credential'});
    if(copilot.kind!=='ready')throw new Error('Could not prepare copilot-only reference');
    const profile=copilot.profiles[0];
    const app=createApp(server.db,{...server.config,aiCopilotVaultProfiles:{openai:profile.id}}).app;
    const admin=await loginAgent(app,'admin@akhbar.tv');
    const runtime=(await admin.get('/api/v1/admin/runtime').expect(200)).body.data;
    expect(runtime.openAiConnectionCheck).toBe('credential-unavailable');
    const result=await admin.post(endpoint+'-review').set(headers).send({}).expect(503);
    expect(result.body.code).toBe('AI_PROVIDER_CHECK_UNAVAILABLE');
    expect(outbound).not.toHaveBeenCalled();
  }finally{vi.unstubAllGlobals();server.close();}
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

it('checks only a reviewed OpenAI vault credential and rejects stale or cross-session reviews', async () => {
  const vaultSecret = 'synthetic-fixture-vault-secret';
  const replacement = 'synthetic-fixture-replacement';
  const server = await createTestServer({
    ...fixtureSettings, AI_OPENAI_CONNECTION_CHECK_ENABLED: 'true', STORED_SECRETS_KEY: randomBytes(32).toString('hex'),
  });
  const outbound = vi.fn(async (_target: string, _init: RequestInit) =>
    Response.json({ object: 'model', id: model, extra: 'synthetic-private-provider-result' }));
  vi.stubGlobal('fetch', outbound);
  try {
    await loginAgent(server.app, 'admin@akhbar.tv');
    const session = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: server.db.dbId };
    const config = { ...server.config, aiCopilotVaultProfiles: {} };
    const app = createApp(server.db, config).app;
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const sessionsBefore = new Set(server.db.listSessions(new Date().toISOString()).map(item => item.id));
    const initial = readAiVaultMetadata(server.db, binding, () => true);
    if (initial.kind !== 'ready') throw new Error('Test vault unavailable');
    const installed = changeAiVault(server.db, binding, () => true, {
      action: 'create', provider: 'openai',name:'فحص OpenAI',purpose:'provider-check',scopes:['system-admin'],selected:true, expectedVersion: initial.version, secret: vaultSecret,
    });
    if (installed.kind !== 'ready') throw new Error('Test profile missing');
    const [profile] = installed.profiles;
    const other = await loginAgent(app, 'admin@akhbar.tv');
    const otherSession = server.db.listSessions(new Date().toISOString()).find(item => !sessionsBefore.has(item.id))!;
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const preview = endpoint + '-review';
    const runtime = await admin.get('/api/v1/admin/runtime').expect(200);
    expect(runtime.body.data).toMatchObject({ openAiConnectionCheck: 'available', openAiConnectionCheckReviewRequired: true });
    expect(runtime.text).not.toContain(profile.id);
    await editor.post(preview).set(headers).send({}).expect(403);
    await admin.post(endpoint).set(headers).send({}).expect(409);
    const first = await admin.post(preview).set(headers).send({}).expect(200);
    expect(first.headers['cache-control']).toBe('no-store');
    expect(first.body.data).toMatchObject({ provider: 'openai', capability: 'model-lookup', model, profile: { id: profile.id, revision: 1 } });
    expect(first.text).not.toContain(vaultSecret);
    expect(outbound).not.toHaveBeenCalled();
    await other.post(endpoint).set(headers).send({ review: first.body.data.review }).expect(409);
    const verified = await admin.post(endpoint).set(headers).send({ review: first.body.data.review }).expect(200);
    expect(verified.body.check).toEqual({ provider: 'openai', capability: 'model-lookup', state: 'verified' });
    expect(verified.text).not.toMatch(/synthetic|fixture/);
    expect(outbound.mock.calls[0][0]).toBe('https://api.openai.com/v1/models/' + model);
    expect(outbound.mock.calls[0][1]).toMatchObject({ method: 'GET', redirect: 'error', headers: { Authorization: 'Bearer ' + vaultSecret } });
    expect(outbound.mock.calls[0][1].body).toBeUndefined();
    await admin.post(endpoint).set(headers).send({ review: first.body.data.review }).expect(409);
    const stale = (await admin.post(preview).set(headers).send({}).expect(200)).body.data.review;
    const rotated = changeAiVault(server.db, binding, () => true, {
      action: 'rotate', id: profile.id, expectedVersion: installed.version, secret: replacement,
    });
    if (rotated.kind !== 'ready') throw new Error('Could not rotate test profile');
    await admin.post(endpoint).set(headers).send({ review: stale }).expect(409);
    expect(outbound).toHaveBeenCalledTimes(1);

    const updated = (await admin.post(preview).set(headers).send({}).expect(200)).body.data;
    expect(updated.profile.revision).toBe(2);
    const clock = vi.spyOn(Date, 'now').mockReturnValue(updated.review.expiresAt);
    try { await admin.post(endpoint).set(headers).send({ review: updated.review }).expect(409); }
    finally { clock.mockRestore(); }
    expect(outbound).toHaveBeenCalledTimes(1);

    const during = (await other.post(preview).set(headers).send({}).expect(200)).body.data.review;
    let start!: () => void;
    let release!: () => void;
    const started = new Promise<void>(resolve => { start = resolve; });
    const waiting = new Promise<void>(resolve => { release = resolve; });
    outbound.mockImplementationOnce(async () => {
      start();
      await waiting;
      return Response.json({ object: 'model', id: model, extra: 'synthetic-private-provider-result' });
    });
    const checking = other.post(endpoint).set(headers).send({ review: during }).then(response => response);
    try {
      await Promise.race([started, checking.then(() => { throw new Error('Expected pending synthetic lookup'); })]);
      server.db.deleteSession(otherSession.id);
    } finally { release(); }
    const refusedResult = await checking;
    expect(refusedResult.status).toBe(403);
    expect(refusedResult.body).not.toHaveProperty('check');
    expect(outbound.mock.calls[1][1].headers).toMatchObject({ Authorization: 'Bearer ' + replacement });
    expect(changeAiVault(server.db, binding, () => true, {
      action: 'revoke', id: profile.id, expectedVersion: rotated.version,
    }).kind).toBe('ready');
    await admin.post(endpoint).set(headers).send({ review: updated.review }).expect(409);
    expect(outbound).toHaveBeenCalledTimes(2);
    expect(server.db.getMeta('ai_daily_request_budget')).toBeNull();
    const audit = server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_CREDENTIAL_CHECK');
    expect(audit.map(row => [row.d.targetId, row.d.userId])).toEqual([[profile.id, session.userId], [profile.id, session.userId]]);
    expect(JSON.stringify(audit)).not.toMatch(/synthetic-fixture|synthetic-key|private-provider/);
  } finally { server.close(); }
});

it.each([
  { provider: 'gemini', flag: 'AI_GEMINI_CONNECTION_CHECK_ENABLED', statusKey: 'geminiConnectionCheck', capability: 'model-lookup',
    expectedState: 'verified', endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture', header: 'x-goog-api-key' },
  { provider: 'openrouter', flag: 'AI_OPENROUTER_CONNECTION_CHECK_ENABLED', statusKey: 'openRouterConnectionCheck', capability: 'key-authentication',
    expectedState: 'key-accepted', endpoint: 'https://openrouter.ai/api/v1/key', header: 'authorization' },
] as const)('reviews $provider with a limited probe to a fixed destination and rejects a stale reference', async fixture => {
  const server = await createTestServer({
    [fixture.flag]: 'true', GEMINI_MODEL: 'models/gemini-fixture', STORED_SECRETS_KEY: randomBytes(32).toString('hex'),
  });
  const secret = 'synthetic-' + fixture.provider + '-vault-secret';
  const outbound = vi.fn(async (_url: string, _options: RequestInit) => Response.json(fixture.provider === 'gemini'
    ? { name: 'models/gemini-fixture', supportedGenerationMethods: ['embedContent'], extra: 'private-fixture' }
    : { data: { label: 'private-fixture', usage: 123.45, limit_remaining: 0, is_free_tier: false } }));
  vi.stubGlobal('fetch', outbound);
  try {
    const seedAdmin = await loginAgent(server.app, 'admin@akhbar.tv');
    const seedSession = server.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: seedSession.userId, sessionId: seedSession.id, databaseId: server.db.dbId };
    const selected = (await seedAdmin.get('/api/v1/admin/runtime').expect(200)).body.data;
    expect(selected[fixture.statusKey]).toBe('not-configured');
    const initial = readAiVaultMetadata(server.db, binding, () => true);
    if (initial.kind !== 'ready') throw new Error('Fixture vault unavailable');
    const installed = changeAiVault(server.db, binding, () => true, {
      action: 'create', provider: fixture.provider,name:'فحص '+fixture.provider,purpose:'provider-check',scopes:['system-admin'],selected:true, expectedVersion: initial.version, secret,
    });
    if (installed.kind !== 'ready') throw new Error('Fixture vault could not be seeded');
    const [profile] = installed.profiles;
    const app = createApp(server.db, { ...server.config, aiCopilotVaultProfiles: {} }).app;
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const editor = await loginAgent(app, 'editor@akhbar.tv');
    const check = '/api/v1/admin/ai/providers/' + fixture.provider + '/check';
    const preview = check + '-review';
    expect((await admin.get('/api/v1/admin/runtime').expect(200)).body.data[fixture.statusKey]).toBe('available');
    await editor.post(preview).set(headers).send({}).expect(403);
    await admin.post(preview).set(headers).send({ model: 'client-selected' }).expect(400);
    await admin.post(check).set(headers).send({}).expect(409);
    const first = await admin.post(preview).set(headers).send({}).expect(200);
    expect(first.body.data).toMatchObject({ provider: fixture.provider, capability: fixture.capability,
      profile: { id: profile.id, revision: 1 } });
    if (fixture.provider === 'gemini') expect(first.body.data.model).toBe('gemini-fixture');
    else expect(first.body.data).not.toHaveProperty('model');
    expect(first.text).not.toContain(secret);
    expect(outbound).not.toHaveBeenCalled();
    const applied = await admin.post(check).set(headers).send({ review: first.body.data.review }).expect(200);
    expect(applied.body.check).toEqual({ provider: fixture.provider, capability: fixture.capability, state: fixture.expectedState });
    expect(applied.text).not.toMatch(/fixture|123\.45|limit_remaining|supportedGenerationMethods/);
    expect(outbound).toHaveBeenCalledOnce();
    const [destination, options] = outbound.mock.calls[0];
    expect(destination).toBe(fixture.endpoint);
    expect(options.method).toBe('GET');
    expect(options.redirect).toBe('error');
    expect(options.body).toBeUndefined();
    expect(new Headers(options.headers).get(fixture.header)).toBe(fixture.provider === 'gemini' ? secret : 'Bearer ' + secret);
    await admin.post(check).set(headers).send({ review: first.body.data.review }).expect(409);
    const unexpected = (await admin.post(preview).set(headers).send({}).expect(200)).body.data.review;
    outbound.mockImplementationOnce(async () => Response.json(fixture.provider === 'gemini'
      ? { name: 'models/unexpected-model', supportedGenerationMethods: ['generateContent'] }
      : { data: { model: 'unexpected-model', limit_remaining: 12 } }));
    await admin.post(check).set(headers).send({ review: unexpected }).expect(200).expect(res => {
      expect(res.body.check).toEqual({ provider: fixture.provider, capability: fixture.capability, state: 'unavailable' });
    });
    const stale = (await admin.post(preview).set(headers).send({}).expect(200)).body.data.review;
    expect(changeAiVault(server.db, binding, () => true, { action: 'revoke', id: profile.id, expectedVersion: installed.version }).kind).toBe('ready');
    await admin.post(check).set(headers).send({ review: stale }).expect(409);
    expect(outbound).toHaveBeenCalledTimes(2);
    const audit = server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_CREDENTIAL_CHECK');
    expect(audit.map(row => row.d.targetId)).toEqual([profile.id, profile.id]);
    expect(JSON.stringify(audit)).not.toContain(secret);
    expect(server.db.getMeta('ai_daily_request_budget')).toBeNull();
  } finally { server.close(); }
});
