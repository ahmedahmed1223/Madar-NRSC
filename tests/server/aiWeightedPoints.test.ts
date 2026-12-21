import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createAiBudget } from '../../src/server/aiBudget';
import { loadConfig } from '../../src/server/config';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const settings = '/api/v1/admin/ai/service-settings';
const generation = '/api/v1/ai-workspace/generation';
const voice = '/api/v1/ai/voice';

it('reserves weighted daily and monthly points per user exactly once across UTC boundaries', () => {
  const values = new Map<string, string>();
  const store = {
    getMeta: (name: string) => values.get(name),
    setMeta: (name: string, value: string) => { values.set(name, value); },
    transaction: <T>(work: () => T) => work(),
  };
  const config = { ...loadConfig({ NODE_ENV: 'test' }).aiUsage, dailyRequests: 100, pointLimits: { daily: 11, monthly: 13 } };
  const budget = createAiBudget(store, config);
  const now = Date.parse('2026-12-30T23:59:59Z');
  const voiceAttempt = { scope: { feature: 'VOICE_TRANSCRIBE' }, now, requestKey: now + '.' + randomUUID() };
  expect(budget.take('a', 'EDITOR', voiceAttempt).allowed).toBe(true);
  expect(budget.take('a', 'EDITOR', voiceAttempt).denial).toBe('request-repeated');
  expect(budget.take('a', 'EDITOR', { scope: { feature: 'GENERAL_CHAT' }, now }).allowed).toBe(true);
  expect(budget.take('a', 'EDITOR', { scope: { feature: 'HEADLINES' }, now })).toMatchObject({
    allowed: false, retryAt: '2026-12-31T00:00:00.000Z',
  });
  expect(budget.take('b', 'EDITOR', { scope: { feature: 'IMAGE' }, now }).allowed).toBe(true);
  expect(budget.points('b', now)?.daily.used).toBe(10);
  const next = createAiBudget(store, config);
  expect(next.take('a', 'EDITOR', { scope: { feature: 'ATTACHMENT' }, now: now + 2000 }).allowed).toBe(true);
  expect(next.take('a', 'EDITOR', { scope: { feature: 'BRIEF' }, now: now + 2000 })).toMatchObject({
    allowed: false, retryAt: '2027-01-01T00:00:00.000Z',
  });
  expect(next.points('a', now + 2000)).toMatchObject({
    daily: { used: 2, limit: 11, remaining: 9 }, monthly: { used: 13, limit: 13, remaining: 0 },
  });
  expect(next.points('a', Date.parse('2027-01-01T00:00:00Z'))?.monthly.used).toBe(0);
  values.set('ai_daily_request_budget', '{');
  expect(next.points('a', now)).toBeNull();
});

it('keeps point and money reservations atomic, enforces role checks and narrows assistant and voice routes', async () => {
  const server = await createTestServer({ GEMINI_API_KEY: 'synthetic-gemini', OPENAI_API_KEY: 'synthetic-openai',
    AI_DEFAULT_PROVIDER: 'openai', OPENROUTER_API_KEY: 'synthetic-router' });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const editor = await loginAgent(server.app, 'editor@akhbar.tv');
    const transport = vi.fn(async (_url: string) => Response.json({
      candidates: [{ content: { parts: [{ text: 'نص مصطنع' }] } }],
    }));
    vi.stubGlobal('fetch', transport);
    const assistant = { provider: 'openrouter', model: 'openrouter/free' };
    const other = { provider: 'openrouter', model: 'openrouter/auto' };
    server.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({ revision: randomUUID(), values: {
      enabled: false, allowedModels: [], defaultModel: null, remote: { routes: [assistant, other], allowContext: false },
    } }));
    const initial = (await admin.get(settings).expect(200)).body.data;
    expect((await admin.get(generation).expect(200)).body.data.points).toBeUndefined();
    const values = { ...initial.values, meteringEnabled: true, pointLimits: { daily: 10, monthly: 100 }, requireKnownAttemptCost: true,
      featureRoutes: { assistant, transcription: { provider: 'gemini', model: 'gemini-voice-test' } } };
    const input = { expectedVersion: initial.version, values };
    await editor.put(settings).set(headers).send(input).expect(403);
    const saved = (await admin.put(settings).set(headers).send(input).expect(200)).body.data;
    expect((await admin.get(generation).expect(200)).body.data.remoteRoutes).toEqual([assistant]);
    await admin.post('/api/v1/ai-workspace/temporary/review').set(headers).send({
      ...other, requestKey: Date.now() + '.' + randomUUID(), text: 'سؤال مصطنع',
      disclosure: { includeHistory: false, includeInstructions: false },
    }).expect(403);
    expect((await admin.get(voice + '/status').expect(200)).body.data.provider).toBe('gemini');
    const transcribe = () => admin.post(voice + '/transcribe').set({ ...headers, 'Content-Type': 'audio/webm',
      'X-Voice-Consent': 'true' }).send(Buffer.from('fixture'));
    await transcribe().expect(503);
    expect((await admin.get(generation)).body.data.points.daily.used).toBe(0);
    const changed = (await admin.put(settings).set(headers).send({ expectedVersion: saved.version,
      values: { ...values, requireKnownAttemptCost: false } }).expect(200)).body.data;
    expect(transport).not.toHaveBeenCalled();
    await transcribe().expect(200);
    expect(transport.mock.calls[0][0]).toContain('/models/gemini-voice-test:generateContent');
    const denied = await transcribe().expect(429);
    expect(denied.body.error).toContain('نقاط');
    expect((await admin.get(generation)).body.data.points.daily.used).toBe(10);
    expect((await editor.get(generation).expect(200)).body.data.points.daily.used).toBe(0);
    const exhausted = await admin.post('/api/v1/ai/copilot').set(headers).send({
      mode: 'IDEAS', provider: 'openai', title: 'موضوع تجريبي',
    }).expect(429);
    expect(exhausted.body.code).toBe('AI_POINTS_BUDGET');
    expect(Number(exhausted.headers['retry-after'])).toBeGreaterThan(0);
    await admin.put(settings).set(headers).send({ expectedVersion: changed.version,
      values: { ...values, featureRoutes: { assistant: null, transcription: null, speech: null } } }).expect(200);
    expect((await admin.get(generation)).body.data).toMatchObject({ enabled: false, browserSpeech: false });
    await transcribe().expect(503);
    expect(transport).toHaveBeenCalledOnce();
  } finally {
    vi.unstubAllGlobals();
    server.close();
  }
});

it('rejects a concurrent duplicate and an over-limit attempt before the first voice response settles', async () => {
  const server = await createTestServer({ OPENAI_API_KEY: 'synthetic-openai', AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  let complete: () => void;
  const pending = new Promise<void>(resolve => { complete = resolve; });
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const transport = vi.fn(async () => {
      await pending;
      return Response.json({ text: 'مادة تجريبية' });
    });
    vi.stubGlobal('fetch', transport);
    const initial = (await admin.get(settings).expect(200)).body.data;
    await admin.put(settings).set(headers).send({ expectedVersion: initial.version,
      values: { ...initial.values, pointLimits: { monthly: 10 } } }).expect(200);
    const key = Date.now() + '.' + randomUUID();
    const post = (id: string) => admin.post(voice + '/transcribe').set({
      ...headers, 'Content-Type': 'audio/webm', 'X-Voice-Consent': 'true', 'X-Voice-Request-Key': id,
    }).send(Buffer.from('fixture'));
    const first = post(key).then(response => response.status);
    await vi.waitFor(() => expect(transport).toHaveBeenCalledOnce());
    await post(key).expect(409);
    await post(Date.now() + '.' + randomUUID()).expect(429);
    expect((await admin.get(generation)).body.data.points.monthly).toMatchObject({ used: 10, remaining: 0 });
    complete!();
    expect(await first).toBe(200);
    expect(transport).toHaveBeenCalledOnce();
  } finally {
    complete!();
    vi.unstubAllGlobals();
    server.close();
  }
});

it('rolls the points and receipt back if recording the attempt fails and keeps scoped totals across legacy calls', async () => {
  const server = await createTestServer();
  try {
    const budget = createAiBudget(server.db, server.config.aiUsage);
    const input = { scope: { feature: 'VOICE_TRANSCRIBE' }, requestKey: Date.now() + '.' + randomUUID() };
    expect(budget.take('a', 'EDITOR', { ...input, recordAdmission: () => { throw Error('simulated write failure'); } }).allowed).toBe(false);
    expect(budget.points('a')?.monthly.used).toBe(0);
    expect(budget.take('a', 'EDITOR', input).allowed).toBe(true);
    expect(budget.take('b', 'EDITOR').allowed).toBe(true);
    expect(budget.points('a')?.monthly.used).toBe(10);
    const zero = createAiBudget(server.db, { ...server.config.aiUsage, pointLimits: { daily: 0 } });
    expect(zero.take('b', 'EDITOR', { scope: { feature: 'GENERAL_CHAT' } }).allowed).toBe(false);
  } finally {
    server.close();
  }
});
