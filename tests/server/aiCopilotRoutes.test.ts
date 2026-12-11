import { randomBytes, randomUUID } from 'node:crypto';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import request from 'supertest';
import { createApp } from '../../src/server/app';
import { AI_VAULT_REGISTRY, changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { createTestServer, loginAgent } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let producer: request.Agent;
let viewer: request.Agent;
let editor: request.Agent;
const headers = { 'X-NRCS-Client': 'web' };
const copilot = '/api/v1/ai/copilot';

beforeAll(async () => {
  server = await createTestServer({ OPENAI_API_KEY: 'test-provider-key', OPENAI_MODEL: 'configured-test-model', AI_DAILY_REQUESTS_BY_ROLE: '{"EDITOR":1}' });
  producer = await loginAgent(server.app, 'producer@akhbar.tv');
  viewer = await loginAgent(server.app, 'trainee@akhbar.tv');
  editor = await loginAgent(server.app, 'editor@akhbar.tv');
});

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });
afterAll(() => server?.close());

describe('AI copilot API', () => {
  it('keeps statuses authenticated and exposes only public model configuration', async () => {
    expect((await request(server.app).get('/api/v1/ai/status')).status).toBe(401);
    const response = await producer.get('/api/v1/ai/status');
    expect(response.status).toBe(200);
    expect(response.headers['cache-control']).toBe('no-store');
    expect(response.body).toEqual({ success: true, configured: true, model: 'configured-test-model', defaultProvider: 'openai', providers: [
      { id: 'openai', model: 'configured-test-model' },
    ], budget: { limit: 120, remaining: 120, resetsAt: expect.any(String) } });
  });

  it('enforces planning access and server-controlled providers before any upstream request', async () => {
    const fetch = vi.fn(async () => new Response(null, { status: 500 }));
    vi.stubGlobal('fetch', fetch);
    const input = { mode: 'QUESTIONS', content: 'تحضير مقابلة' };
    expect((await viewer.post(copilot).set(headers).send(input)).status).toBe(403);
    expect((await producer.post(copilot).set(headers).send({ ...input, model: 'arbitrary-model' })).status).toBe(400);
    expect((await producer.post(copilot).set(headers).send({ ...input, provider: 'https://example.test' })).status).toBe(400);
    const unavailable = await producer.post(copilot).set(headers).send({ ...input, provider: 'openrouter' });
    expect(unavailable.status).toBe(503);
    expect(unavailable.body.code).toBe('AI_NOT_CONFIGURED');
    expect(fetch).not.toHaveBeenCalled();
  });

  it('returns suggestions through the API using the configured default', async () => {
    const suggestions = [{ title: 'ما أثر القرار؟', reason: 'توضيح النتائج' }];
    const fetch = vi.fn(async () => Response.json({ status: 'completed', output: [
      { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: JSON.stringify({ suggestions }) }] },
    ] }));
    vi.stubGlobal('fetch', fetch);
    const response = await producer.post(copilot).set(headers).send({ mode: 'QUESTIONS', content: 'تحضير مقابلة' });
    expect(response.status).toBe(200);
    expect(response.body).toEqual({ success: true, data: { type: 'QUESTIONS', suggestions }, budget: { limit: 120, remaining: 119, resetsAt: expect.any(String) } });
    expect(fetch).toHaveBeenCalledOnce();
  });

  it('returns a sanitized 502 when a provider supplies an unusable editor result', async () => {
    const fetch = vi.fn(async () => Response.json({ status: 'completed', output: [
      { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: '{"upstreamDetail":"private diagnostic"}' }] },
    ] }));
    vi.stubGlobal('fetch', fetch);
    const response = await producer.post(copilot).set(headers).send({ mode: 'TV_REWRITE', title: 'عنوان الخبر الحالي' });
    expect(response.status).toBe(502);
    expect(response.body.code).toBe('AI_BAD_RESPONSE');
    expect(response.text).not.toContain('private diagnostic');
  });

  it('blocks sensitive requests before charging and enforces the effective role daily limit', async () => {
    const fetch = vi.fn(async () => Response.json({ status: 'completed', output: [
      { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: '{"suggestions":[]}' }] },
    ] }));
    vi.stubGlobal('fetch', fetch);
    const payload = { mode: 'QUESTIONS', content: 'تحضير مقابلة' };
    const sensitive = await editor.post(copilot).set(headers).send({ ...payload, sensitive: true });
    expect(sensitive.status).toBe(400);
    expect(sensitive.body.code).toBe('AI_SENSITIVE_CONTENT');
    expect(fetch).not.toHaveBeenCalled();
    expect((await editor.get('/api/v1/ai/status')).body.budget).toMatchObject({ limit: 1, remaining: 1 });
    expect((await editor.post(copilot).set(headers).send(payload)).body.budget).toMatchObject({ limit: 1, remaining: 0 });
    const exhausted = await editor.post(copilot).set(headers).send(payload);
    expect(exhausted.status).toBe(429);
    expect(exhausted.body.code).toBe('AI_DAILY_BUDGET');
    expect(Number(exhausted.headers['retry-after'])).toBeGreaterThan(0);
    expect(fetch).toHaveBeenCalledOnce();
  });


  it('atomically applies a department monthly cap across staff sessions without sending a second upstream request', async () => {
    const owned = await createTestServer({
      OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '5', AI_REQUEST_LIMITS: '{"department":{"monthly":1}}',
    });
    try {
      for (const id of ['usr-1', 'usr-2']) {
        const row = owned.db.getRow('users', id)!;
        owned.db.writeRow('users', id, { ...row.d, departmentId: 'test-editorial' }, row.p, null);
      }
      const administrator = await loginAgent(owned.app, 'admin@akhbar.tv');
      const colleague = await loginAgent(owned.app, 'editor@akhbar.tv');
      const fetch = vi.fn(async () => Response.json({ status: 'completed', output: [
        { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: '{"suggestions":[]}' }] },
      ] }));
      vi.stubGlobal('fetch', fetch);
      const nextKey = () => Date.now() + '.' + randomUUID();
      const issue = (account: request.Agent, key: string) => account.post(copilot)
        .set({ ...headers, 'Idempotency-Key': key }).send({ mode: 'QUESTIONS', content: 'مراجعة تحريرية' });
      const editorKey = nextKey();
      const adminKey = nextKey();
      const [fromEditor, fromAdmin] = await Promise.all([issue(colleague, editorKey), issue(administrator, adminKey)]);
      expect([fromEditor.status, fromAdmin.status].sort()).toEqual([200, 429]);
      const rejected = fromEditor.status === 429 ? fromEditor : fromAdmin;
      expect(rejected.body.code).toBe('AI_SCOPED_BUDGET');
      expect(Number(rejected.headers['retry-after'])).toBeGreaterThan(0);
      const replay = fromEditor.status === 200 ? await issue(colleague, editorKey) : await issue(administrator, adminKey);
      expect(replay.body.code).toBe('AI_REQUEST_ALREADY_RESERVED');
      expect(fetch).toHaveBeenCalledOnce();
    } finally { owned.close(); }
  });


  it('returns budget unverified and does not call a provider after a reservation rollback', async () => {
    const owned = await createTestServer({
      DATABASE_ENGINE: 'sqlite', OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '1',
    });
    try {
      const account = await loginAgent(owned.app, 'producer@akhbar.tv');
      const key = 'ai_daily_request_budget';
      const original = JSON.stringify({ day: new Date().toISOString().slice(0, 10), counts: { 'separate-fixture': 1 } });
      const persist = owned.db.setMeta.bind(owned.db);
      persist(key, original);
      const fetch = vi.fn(async () => new Response(null, { status: 500 }));
      vi.stubGlobal('fetch', fetch);
      const failure = vi.spyOn(owned.db, 'setMeta').mockImplementation((name, value) => {
        persist(name, value);
        if (name === key) throw Error('private synthetic ledger diagnostic');
      });
      try {
        const response = await account.post(copilot).set(headers).send({ mode: 'QUESTIONS', content: 'تحضير مقابلة' });
        expect(response.status).toBe(503);
        expect(response.body.code).toBe('AI_BUDGET_UNVERIFIED');
        expect(response.headers['retry-after']).toBeUndefined();
        expect(response.text).not.toContain('private synthetic ledger diagnostic');
        expect(fetch).not.toHaveBeenCalled();
        expect(owned.db.getMeta(key)).toBe(original);
      } finally { failure.mockRestore(); }
      expect((await account.get('/api/v1/ai/status')).body.budget).toMatchObject({ limit: 1, remaining: 1 });
    } finally { owned.close(); }
  });

  it('fails closed before any request charge when known cost is explicitly required', async () => {
    const owned = await createTestServer({
      OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '2', AI_REQUIRE_KNOWN_ATTEMPT_COST: 'true',
    });
    try {
      const account = await loginAgent(owned.app, 'producer@akhbar.tv');
      const fetch = vi.fn(async () => new Response(null, { status: 500 }));
      vi.stubGlobal('fetch', fetch);
      const status = await account.get('/api/v1/ai/status').expect(200);
      expect(status.body.budget).toMatchObject({ limit: 2, remaining: 0, blocked: 'unverified-cost' });
      const response = await account.post(copilot).set({ ...headers, 'Idempotency-Key': Date.now() + '.' + randomUUID() }).send({ mode: 'QUESTIONS', content: 'سؤال تجريبي' });
      expect(response.status).toBe(503);
      expect(response.body.code).toBe('AI_COST_UNVERIFIED');
      expect(response.headers['retry-after']).toBeUndefined();
      expect(fetch).not.toHaveBeenCalled();
      expect(owned.db.getMeta('ai_daily_request_budget')).toBeNull();
      expect(owned.db.listMetadataWithPrefix('ai_copilot_request:')).toEqual([]);
    } finally { owned.close(); }
  });

  it('blocks a concurrent replay and keeps the same reservation after an ambiguous provider result', async () => {
    const owned = await createTestServer({ OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '2' });
    try {
      const account = await loginAgent(owned.app, 'producer@akhbar.tv');
      const other = await loginAgent(owned.app, 'editor@akhbar.tv');
      const marker = 'synthetic confidential prompt';
      const body = { mode: 'QUESTIONS', content: marker };
      const issued = await account.get('/api/v1/ai/request-key').expect(200);
      expect(issued.headers['cache-control']).toBe('no-store');
      expect(owned.db.listMetadataWithPrefix('ai_copilot_request:')).toEqual([]);
      const key = issued.body.data.key as string;
      expect(Math.abs(Date.now() - Number(key.split('.')[0]))).toBeLessThan(10_000);
      const fetch = vi.fn(async () => { throw new Error('synthetic provider timeout'); });
      vi.stubGlobal('fetch', fetch);
      const submit = (actor: request.Agent, requestKey = key, content = marker) => actor.post(copilot)
        .set({ ...headers, 'Idempotency-Key': requestKey }).send({ ...body, content });

      const responses = await Promise.all([submit(account), submit(account)]);
      expect(responses.map(response => response.status).sort()).toEqual([409, 502]);
      expect(responses.find(response => response.status === 409)?.body.code).toBe('AI_REQUEST_ALREADY_RESERVED');
      const replay = await submit(account, key, 'changed request with the same key');
      expect(replay.status).toBe(409);
      expect(replay.body.code).toBe('AI_REQUEST_ALREADY_RESERVED');
      expect(fetch).toHaveBeenCalledOnce();
      expect((await account.get('/api/v1/ai/status')).body.budget.remaining).toBe(1);
      expect((await submit(account, (Date.now() - 86_400_000 - 1000) + '.' + randomUUID())).body.code).toBe('AI_REQUEST_KEY_EXPIRED');
      expect((await submit(account, (Date.now() + 120_000) + '.' + randomUUID())).body.code).toBe('AI_REQUEST_KEY_EXPIRED');
      expect((await submit(account, 'not-a-valid-key')).body.code).toBe('AI_REQUEST_KEY_INVALID');
      expect(fetch).toHaveBeenCalledOnce();

      expect((await submit(other)).status).toBe(502);
      expect(fetch).toHaveBeenCalledTimes(2);
      const receipts = owned.db.listMetadataWithPrefix('ai_copilot_request:');
      expect(receipts).toHaveLength(2);
      expect(receipts.every(({ value }) => Object.keys(JSON.parse(value)).join() === 'expiresAt')).toBe(true);
      expect(JSON.stringify(receipts)).not.toContain(marker);
      expect(JSON.stringify(receipts)).not.toContain(key);
    } finally { owned.close(); }
  });

  it('rejects a withdrawn session at reservation without charging or calling the provider', async () => {
    const owned = await createTestServer({
      OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '1',
    });
    try {
      const account = await loginAgent(owned.app, 'producer@akhbar.tv');
      const [session] = owned.db.listSessions(new Date().toISOString());
      expect(session).toBeDefined();
      const fetch = vi.fn(async () => new Response(null, { status: 500 }));
      vi.stubGlobal('fetch', fetch);
      const transact = owned.db.transaction.bind(owned.db);
      const pending = vi.spyOn(owned.db, 'transaction').mockImplementationOnce(work => {
        owned.db.deleteSession(session.id);
        return transact(work);
      });
      try {
        const response = await account.post(copilot).set(headers).send({ mode: 'QUESTIONS', content: 'سؤال تجريبي' });
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('AI_ACCESS_CHANGED');
        expect(pending).toHaveBeenCalled();
        expect(fetch).not.toHaveBeenCalled();
        expect(owned.db.getMeta('ai_daily_request_budget')).toBeNull();
      } finally { pending.mockRestore(); }
    } finally { owned.close(); }
  });

  it('withholds provider dispatch when a post-commit role change invalidates the reservation', async () => {
    const owned = await createTestServer({
      OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '1',
      AI_DAILY_REQUESTS_BY_ROLE: '{"EDITOR":0}',
    });
    try {
      const account = await loginAgent(owned.app, 'producer@akhbar.tv');
      const [session] = owned.db.listSessions(new Date().toISOString());
      expect(session).toBeDefined();
      const actor = owned.db.getRow('users', session.userId)!;
      const fetch = vi.fn(async () => new Response(null, { status: 500 }));
      vi.stubGlobal('fetch', fetch);
      const persist = owned.db.setMeta.bind(owned.db);
      const reservation = vi.spyOn(owned.db, 'setMeta').mockImplementation((key, value) => {
        persist(key, value);
        if (key === 'ai_daily_request_budget') {
          owned.db.afterCommit(() => {
            owned.db.writeRow('users', actor.id, { ...actor.d, role: 'EDITOR', customRoleId: undefined }, actor.p, null);
          });
        }
      });
      try {
        const response = await account.post(copilot).set(headers).send({ mode: 'QUESTIONS', content: 'سؤال تجريبي' });
        expect(owned.db.getRow('users', actor.id)?.d.role).toBe('EDITOR');
        expect(response.status).toBe(403);
        expect(response.body.code).toBe('AI_ACCESS_CHANGED');
        expect(fetch).not.toHaveBeenCalled();
        expect(JSON.parse(owned.db.getMeta('ai_daily_request_budget')!).counts).toEqual({ [actor.id]: 1 });
      } finally { reservation.mockRestore(); }
    } finally { owned.close(); }
  });

  it('withholds a generated result when the station changes during the provider attempt', async () => {
    const owned = await createTestServer({
      OPENAI_API_KEY: 'synthetic-key', AI_DAILY_REQUESTS: '1',
    });
    try {
      const account = await loginAgent(owned.app, 'producer@akhbar.tv');
      const [session] = owned.db.listSessions(new Date().toISOString());
      expect(session).toBeDefined();
      const actor = owned.db.getRow('users', session.userId)!;
      const marker = 'synthetic generated suggestion';
      const fetch = vi.fn(async () => {
        owned.db.writeRow('users', actor.id, { ...actor.d, stationId: 'synthetic-other-station' }, actor.p, null);
        return Response.json({ status: 'completed', output: [
          { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: JSON.stringify({ suggestions: [{ title: marker, reason: 'fixture' }] }) }] },
        ] });
      });
      vi.stubGlobal('fetch', fetch);
      const response = await account.post(copilot).set(headers).send({ mode: 'QUESTIONS', content: 'سؤال تجريبي' });
      expect(response.status).toBe(403);
      expect(response.body.code).toBe('AI_ACCESS_CHANGED');
      expect(response.text).not.toContain(marker);
      expect(fetch).toHaveBeenCalledOnce();
      expect((await account.get('/api/v1/ai/status')).body.budget).toMatchObject({ limit: 1, remaining: 0 });
    } finally { owned.close(); }
  });

  it('does not reset unreadable quota before contacting the provider', async () => {
    const key = 'ai_daily_request_budget';
    const original = server.db.getMeta(key);
    const fetch = vi.fn(async () => Response.json({ status: 'completed', output: [
      { type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [], text: '{"suggestions":[]}' }] },
    ] }));
    vi.stubGlobal('fetch', fetch);
    try {
      for (const invalid of ['{', JSON.stringify({ day: '9999-01-01', counts: {} }),
        JSON.stringify({ day: new Date().toISOString().slice(0, 10), counts: { 'unverified-usage': -1 } })]) {
        server.db.setMeta(key, invalid);
        const response = await producer.post(copilot).set(headers).send({ mode: 'QUESTIONS', content: 'سؤال تجريبي' });
        expect(response.status).toBe(503);
        expect(response.body.code).toBe('AI_BUDGET_UNVERIFIED');
        expect(response.headers['retry-after']).toBeUndefined();
        expect(fetch).not.toHaveBeenCalled();
        expect(server.db.getMeta(key)).toBe(invalid);
        const status = await producer.get('/api/v1/ai/status');
        expect(status.status).toBe(200);
        expect(status.body.budget).toMatchObject({ remaining: 0, blocked: 'unverified-ledger' });
      }
    } finally {
      if (original !== null) server.db.setMeta(key, original);
    }
  });
});

it('uses only the server-selected encrypted OpenAI reference and fences rotation and revocation at dispatch', async () => {
  const missingId = randomUUID();
  const first = 'synthetic-first-managed-key';
  const second = 'synthetic-rotated-managed-key';
  const owned = await createTestServer({
    AI_COPILOT_OPENAI_VAULT_PROFILE_ID: missingId, STORED_SECRETS_KEY: randomBytes(32).toString('hex'),
    OPENAI_API_KEY: 'synthetic-environment-fallback', OPENAI_MODEL: 'synthetic-model',
    AI_DEFAULT_PROVIDER: 'openai', AI_DAILY_REQUESTS: '4',
  });
  const outbound = vi.fn(async (_url: string, _request?: RequestInit) => Response.json({
    status: 'completed', output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [],
      text: '{"suggestions":[{"title":"سؤال تجريبي","reason":"توضيح"}]}' }] }],
  }));
  vi.stubGlobal('fetch', outbound);
  try {
    await loginAgent(owned.app, 'admin@akhbar.tv');
    const missing = await loginAgent(owned.app, 'producer@akhbar.tv');
    const session = owned.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: owned.db.dbId };
    const authorize = () => true;
    const initial = readAiVaultMetadata(owned.db, binding, authorize);
    if (initial.kind !== 'ready') throw new Error('Synthetic vault unavailable');
    const payload = { mode: 'QUESTIONS', content: 'تحضير مقابلة تجريبية' };
    expect((await missing.get('/api/v1/ai/status').expect(200)).body.providers).toEqual([]);
    await missing.post(copilot).set(headers).send(payload).expect(503);
    expect(outbound).not.toHaveBeenCalled();
    expect(owned.db.getMeta('ai_daily_request_budget')).toBeNull();

    const created = changeAiVault(owned.db, binding, authorize, {
      action: 'create', provider: 'openai', expectedVersion: initial.version, secret: first,
    });
    if (created.kind !== 'ready') throw new Error('Could not provision synthetic OpenAI profile');
    const id = created.profiles[0].id;
    const app = createApp(owned.db, { ...owned.config, aiCopilotVaultProfiles: { openai: id } }).app;
    const producer = await loginAgent(app, 'producer@akhbar.tv');
    const status = await producer.get('/api/v1/ai/status').expect(200);
    expect(status.body.providers).toEqual([{ id: 'openai', model: 'synthetic-model' }]);
    expect(status.text.includes(id) || status.text.includes(first)).toBe(false);
    await producer.post(copilot).set(headers).send({ ...payload, sensitive: true }).expect(400);
    await producer.post(copilot).set(headers).send({ ...payload, profileId: id }).expect(400);
    const noCost = createApp(owned.db, {
      ...owned.config, aiCopilotVaultProfiles: { openai: id },
      aiUsage: { ...owned.config.aiUsage, requireKnownAttemptCost: true },
    }).app;
    const budgetGuard = await loginAgent(noCost, 'producer@akhbar.tv');
    await budgetGuard.post(copilot).set(headers).send(payload).expect(503).expect(res => {
      expect(res.body.code).toBe('AI_COST_UNVERIFIED');
    });
    expect(owned.db.getMeta('ai_daily_request_budget')).toBeNull();
    expect(outbound).not.toHaveBeenCalled();
    const requestHeaders = { ...headers, 'Idempotency-Key': Date.now() + '.' + randomUUID() };
    const accepted = await producer.post(copilot).set(requestHeaders).send(payload).expect(200);
    expect(accepted.body.budget.remaining).toBe(3);
    await producer.post(copilot).set(requestHeaders).send(payload).expect(409);
    const rotated = changeAiVault(owned.db, binding, authorize, {
      action: 'rotate', id, expectedVersion: created.version, secret: second,
    });
    if (rotated.kind !== 'ready') throw new Error('Could not rotate synthetic profile');
    await producer.post(copilot).set(headers).send(payload).expect(200);
    expect(outbound.mock.calls.map(([url, init]) => [url, new Headers(init?.headers).get('authorization')])).toEqual([
      ['https://api.openai.com/v1/responses', 'Bearer ' + first], ['https://api.openai.com/v1/responses', 'Bearer ' + second],
    ]);
    expect(accepted.text.includes(first) || accepted.text.includes(second)).toBe(false);
    outbound.mockImplementationOnce(async () => Response.json({
      status: 'completed', output: [{ type: 'message', id: 'msg_fixture', role: 'assistant', content: [{ type: 'output_text', annotations: [],
        text: JSON.stringify({ suggestions: [{ title: second, reason: 'synthetic upstream reflection' }] }) }] }],
    }));
    const reflected = await producer.post(copilot).set(headers).send(payload).expect(502);
    expect(reflected.text.includes(second)).toBe(false);
    expect((await producer.get('/api/v1/ai/status').expect(200)).body.budget.remaining).toBe(1);
    const transaction = owned.db.transaction.bind(owned.db);
    const setMeta = owned.db.setMeta.bind(owned.db);
    let reservationWritten = false;
    const observeBudget = vi.spyOn(owned.db, 'setMeta').mockImplementation((key, value) => {
      setMeta(key, value);
      if (key === 'ai_daily_request_budget') reservationWritten = true;
    });
    const crossBoundary = vi.spyOn(owned.db, 'transaction').mockImplementation(callback => {
      const result = transaction(callback);
      if (reservationWritten) {
        reservationWritten = false;
        expect(changeAiVault(owned.db, binding, authorize, { action: 'revoke', id, expectedVersion: rotated.version }).kind).toBe('ready');
      }
      return result;
    });
    try {
      await producer.post(copilot).set(headers).send(payload).expect(409).expect(res => {
        expect(res.body.code).toBe('AI_CREDENTIAL_CHANGED');
      });
    } finally { crossBoundary.mockRestore(); observeBudget.mockRestore(); }
    await producer.post(copilot).set(headers).send(payload).expect(503);
    expect(outbound).toHaveBeenCalledTimes(3);
    expect((await producer.get('/api/v1/ai/status').expect(200)).body.budget.remaining).toBe(0);
    const uses = owned.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_CREDENTIAL_USE');
    expect(uses.map(row => row.d.targetId)).toEqual([id, id, id]);
    expect(JSON.stringify(uses).includes(first) || JSON.stringify(uses).includes(second)).toBe(false);
  } finally { owned.close(); }
});

it('fails closed on an explicit empty or out-of-workspace vault choice despite an environment API key',async()=>{
  const secret='synthetic-scoped-only-key';
  const owned=await createTestServer({STORED_SECRETS_KEY:randomBytes(32).toString('hex'),OPENAI_API_KEY:'synthetic-env-fallback',
    OPENAI_MODEL:'synthetic-model',AI_DEFAULT_PROVIDER:'openai',AI_DAILY_REQUESTS:'4'});
  const generated=JSON.stringify({suggestions:[{title:'سؤال تجريبي',reason:'توضيح'}]});
  const outbound=vi.fn(async(_url:string,_request?:RequestInit)=>Response.json({status:'completed',output:[{type:'message',id:'msg_fixture',role:'assistant',
    content:[{type:'output_text',annotations:[],text:generated}]}]}));
  vi.stubGlobal('fetch',outbound);
  try{
    await loginAgent(owned.app,'admin@akhbar.tv');
    const session=owned.db.listSessions(new Date().toISOString()).find(item=>item.userId==='usr-1')!;
    const binding={userId:session.userId,sessionId:session.id,databaseId:owned.db.dbId};
    const initial=readAiVaultMetadata(owned.db,binding,()=>true);
    if(initial.kind!=='ready')throw new Error('Test vault unavailable');
    const selected=changeAiVault(owned.db,binding,()=>true,{action:'create',provider:'openai',name:'مرجع الأخبار',purpose:'copilot',scopes:['newsroom'],selected:true,
      expectedVersion:initial.version,secret});
    if(selected.kind!=='ready')throw new Error('Could not prepare scoped credential');
    const app=createApp(owned.db,{...owned.config,aiCopilotVaultProfiles:{}}).app;
    const producer=await loginAgent(app,'producer@akhbar.tv');
    const payload={mode:'QUESTIONS',content:'مادة مصطنعة'};
    await producer.post(copilot).set(headers).send({...payload,workspace:'programmes'}).expect(503).expect(response=>{
      expect(response.body.code).toBe('AI_CREDENTIAL_UNAVAILABLE');
    });
    expect(outbound).not.toHaveBeenCalled();
    expect((await producer.get('/api/v1/ai/status').expect(200)).body.providers).toEqual([{id:'openai',model:'synthetic-model'}]);

    await producer.post(copilot).set(headers).send({...payload,workspace:'newsroom'}).expect(200);
    expect(new Headers(outbound.mock.calls[0][1]?.headers).get('authorization')).toBe('Bearer '+secret);
    const latest=readAiVaultMetadata(owned.db,binding,()=>true);
    if(latest.kind!=='ready')throw new Error('Test vault became unavailable');
    const profile=latest.profiles.find(item=>item.id===selected.profiles[0].id)!;
    const disabled=changeAiVault(owned.db,binding,()=>true,{action:'configure',id:profile.id,name:profile.name,purpose:profile.purpose,scopes:profile.scopes,
      selected:false,expectedVersion:latest.version});
    if(disabled.kind!=='ready')throw new Error('Could not clear the explicit reference');
    expect(disabled.selected['openai:copilot']).toBeNull();
    expect((await producer.get('/api/v1/ai/status').expect(200)).body.providers).toEqual([]);
    await producer.post(copilot).set(headers).send({...payload,workspace:'newsroom'}).expect(503).expect(response=>{
      expect(response.body.code).toBe('AI_CREDENTIAL_UNAVAILABLE');
    });
    expect(outbound).toHaveBeenCalledTimes(1);

    owned.db.setMeta(AI_VAULT_REGISTRY,'synthetic-malformed-registry');
    expect((await producer.get('/api/v1/ai/status').expect(200)).body.providers).toEqual([]);
    await producer.post(copilot).set(headers).send({...payload,workspace:'newsroom'}).expect(503).expect(response=>{
      expect(response.body.code).toBe('AI_CREDENTIAL_UNAVAILABLE');
    });
    expect(outbound).toHaveBeenCalledTimes(1);
  }finally{owned.close();}
});

it.each([
  { provider: 'gemini', apiKeyHeader: 'x-goog-api-key', model: 'models/gemini-fixture',
    endpoint: 'https://generativelanguage.googleapis.com/v1beta/models/gemini-fixture:generateContent' },
  { provider: 'openrouter', apiKeyHeader: 'authorization', model: 'fixture/model',
    endpoint: 'https://openrouter.ai/api/v1/chat/completions' },
] as const)('locks managed $provider to its provider, replaces the old key and rejects stale authorization', async fixture => {
  const { provider, apiKeyHeader, model, endpoint } = fixture;
  const initialKey = 'synthetic-vault-' + provider + '-original';
  const rotatedKey = 'synthetic-vault-' + provider + '-replacement';
  const envKey = 'synthetic-env-key-will-not-be-used';
  const owned = await createTestServer({
    STORED_SECRETS_KEY: randomBytes(32).toString('hex'), AI_PROVIDER_CATALOG_ENABLED: 'true',
    [provider === 'gemini' ? 'GEMINI_API_KEY' : 'OPENROUTER_API_KEY']: envKey,
    [provider === 'gemini' ? 'GEMINI_MODEL' : 'OPENROUTER_MODEL']: model,
  });
  vi.stubEnv('GOOGLE_GEMINI_BASE_URL', 'https://synthetic-base-url.invalid');
  const generated = JSON.stringify({ suggestions: [{ title: 'سؤال', reason: 'سبب' }] });
  const outbound = vi.fn(async (_url: string, _init?: RequestInit) => Response.json(provider === 'gemini'
    ? { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: 'synthetic thought', thought: true }, { text: generated }] } }] }
    : { choices: [{ finish_reason: 'stop', message: { content: generated } }] }));
  vi.stubGlobal('fetch', outbound);
  try {
    await loginAgent(owned.app, 'admin@akhbar.tv');
    const session = owned.db.listSessions(new Date().toISOString()).find(item => item.userId === 'usr-1')!;
    const binding = { userId: session.userId, sessionId: session.id, databaseId: owned.db.dbId };
    const allow = () => true;
    const empty = readAiVaultMetadata(owned.db, binding, allow);
    if (empty.kind !== 'ready') throw new Error('Test vault unavailable');
    const other = changeAiVault(owned.db, binding, allow, {
      action: 'create', provider: 'openai', expectedVersion: empty.version, secret: 'synthetic-unrelated-provider',
    });
    if (other.kind !== 'ready') throw new Error('Could not prepare mismatched provider');
    const configured = changeAiVault(owned.db, binding, allow, {
      action: 'create', provider, expectedVersion: other.version, secret: initialKey,
    });
    if (configured.kind !== 'ready') throw new Error('Could not prepare test provider');
    const [wrongProfile, profile] = configured.profiles;
    const mismatchedApp = createApp(owned.db, { ...owned.config, aiCopilotVaultProfiles: { [provider]: wrongProfile.id } }).app;
    const mismatched = await loginAgent(mismatchedApp, 'producer@akhbar.tv');
    const payload = { mode: 'QUESTIONS', provider, content: 'مادة مصطنعة' };
    expect((await mismatched.get('/api/v1/ai/status').expect(200)).body.providers).toEqual([]);
    await mismatched.post(copilot).set(headers).send(payload).expect(503).expect(res => {
      expect(res.body.code).toBe('AI_CREDENTIAL_UNAVAILABLE');
    });
    expect(outbound).not.toHaveBeenCalled();

    const app = createApp(owned.db, { ...owned.config, aiCopilotVaultProfiles: { [provider]: profile.id } }).app;
    const producer = await loginAgent(app, 'producer@akhbar.tv');
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const status = await producer.get('/api/v1/ai/status').expect(200);
    expect(status.body.providers).toEqual([{ id: provider, model }]);
    expect(status.text).not.toContain(profile.id);
    await producer.post(copilot).set(headers).send({ ...payload, sensitive: true }).expect(400);
    const used = await producer.post(copilot).set(headers).send(payload).expect(200);
    expect(used.body.data.suggestions).toEqual([{ title: 'سؤال', reason: 'سبب' }]);

    const base = '/api/v1/admin/ai/providers/';
    const rotateInput = { action: 'rotate', profileId: profile.id, expectedVersion: configured.version };
    const review = (await admin.post(base + 'preview-credential').set(headers).send(rotateInput).expect(200)).body.data;
    const transaction = owned.db.transaction.bind(owned.db);
    const setMeta = owned.db.setMeta.bind(owned.db);
    let reserved = false;
    const observe = vi.spyOn(owned.db, 'setMeta').mockImplementation((key, value) => {
      setMeta(key, value);
      if (key === 'ai_daily_request_budget') reserved = true;
    });
    const race = vi.spyOn(owned.db, 'transaction').mockImplementation(callback => {
      const result = transaction(callback);
      if (reserved) {
        reserved = false;
        expect(changeAiVault(owned.db, binding, allow, { action: 'rotate', id: profile.id,
          expectedVersion: configured.version, secret: rotatedKey }).kind).toBe('ready');
      }
      return result;
    });
    try {
      await producer.post(copilot).set(headers).send(payload).expect(409).expect(res => {
        expect(res.body.code).toBe('AI_CREDENTIAL_CHANGED');
      });
    } finally { race.mockRestore(); observe.mockRestore(); }
    expect(outbound).toHaveBeenCalledOnce();
    await admin.post(base + 'apply-credential').set(headers).send({ ...rotateInput, review: review.review,
      fingerprint: review.fingerprint, secret: initialKey }).expect(409).expect(res => {
      expect(res.body.code).toBe('AI_PROVIDER_VERSION_CHANGED');
    });
    await producer.post(copilot).set(headers).send(payload).expect(200);
    const current = readAiVaultMetadata(owned.db, binding, allow);
    if (current.kind !== 'ready') throw new Error('Could not read rotated test provider');
    expect(changeAiVault(owned.db, binding, allow, { action: 'revoke', id: profile.id, expectedVersion: current.version }).kind).toBe('ready');
    await producer.post(copilot).set(headers).send(payload).expect(503);
    expect(outbound.mock.calls.map(([url, init]) => [url, init?.redirect, new Headers(init?.headers).get(apiKeyHeader)])).toEqual(
      [initialKey, rotatedKey].map(key => [endpoint, 'error', provider === 'gemini' ? key : 'Bearer ' + key]),
    );
    if (provider === 'gemini') {
      const [, init] = outbound.mock.calls[0];
      expect(JSON.parse(String(init?.body))).toMatchObject({
        contents: [{ role: 'user', parts: [{ text: expect.stringContaining(payload.content) }] }],
        generationConfig: { responseMimeType: 'application/json' },
      });
      expect(new Headers(init?.headers).has('authorization')).toBe(false);
    } else {
      const [, init] = outbound.mock.calls[0];
      expect(JSON.parse(String(init?.body))).toMatchObject({ model, provider: { allow_fallbacks: false } });
    }
    const uses = owned.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_CREDENTIAL_USE');
    expect(uses.map(row => row.d.targetId)).toEqual([profile.id, profile.id]);
    for (const canary of [initialKey, rotatedKey, envKey]) expect(JSON.stringify(uses).includes(canary)).toBe(false);
    expect((await producer.get('/api/v1/ai/status').expect(200)).body.budget.remaining).toBe(117);
  } finally { owned.close(); }
});
