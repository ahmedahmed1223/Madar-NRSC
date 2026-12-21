import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAiBudget } from '../../src/server/aiBudget';
import { changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { readAiMonetaryBudget } from '../../src/server/aiMonetaryBudget';
import { readAiServicePreferences } from '../../src/server/aiServicePreferences';
import { workspaceScopeKey } from '../../src/server/aiWorkspace/threads';
import { workspaceTurnJournal } from '../../src/server/aiWorkspace/turnJournal';
import type { AiServicePreferences } from '../../src/shared/aiServicePreferences';
import { createTestServer, loginAgent } from '../helpers';

const base = '/api/v1/ai-workspace';
const web = { 'X-NRCS-Client': 'web' };
const route = { provider: 'openai', model: 'example-chat' } as const;
const modelId = 'gpt-4o-mini-tts';
const tariff = {
  provider: 'openai', modelId, priceRef: 'synthetic', currency: 'USD',
  pricedAt: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
  inputPerMillion: '0', outputPerMillion: '0', maxChargePerAttempt: '0.2',
} as const;
const budgets = { USD: { daily: '1' } };
const reply = 'رد عربي محفوظ';
const secret = 'synthetic-only-' + randomUUID();
const mp3 = Buffer.from('ID3' + 'x'.repeat(80));
const review = () => ({ action: 'review', turnId });
const speak = ({ requestKey, confirmation }: { requestKey: string; confirmation: string }) =>
  ({ action: 'speak', turnId, consent: true, requestKey, confirmation });

let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: Awaited<ReturnType<typeof loginAgent>>;
let turnId: string;
let endpoint: string;
const post = (body: object) => owner.post(endpoint).set(web).send(body);
const points = () => createAiBudget(server.db, server.config.aiUsage).points('usr-1')?.daily.used;
const audits = () => server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_SPEECH_CONSENT');
const configure = (overrides: Partial<AiServicePreferences> = {}) => {
  const values = { ...readAiServicePreferences(server.db, server.config).values,
    featureRoutes: { speech: modelId }, monetaryBudgets: budgets, textTariffs: [tariff], ...overrides };
  server.db.setMeta('integrations.aiGateway.servicePreferences.v1', JSON.stringify({ revision: randomUUID(), values }));
};

beforeEach(async () => {
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external requests'));
  server = await createTestServer({ STORED_SECRETS_KEY: randomBytes(32).toString('hex'), AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  const { db } = server;
  const admin = { userId: 'usr-1', sessionId: randomUUID(), databaseId: db.dbId };
  db.createSession(admin.sessionId, admin.userId, 3600000, undefined, undefined);
  const initial = readAiVaultMetadata(db, admin, () => true);
  if (initial.kind !== 'ready') throw new Error('Fixture vault unavailable');
  expect(changeAiVault(db, admin, () => true, {
    action: 'create', provider: 'openai', secret, expectedVersion: initial.version,
    selected: true, name: 'اختبار', purpose: 'copilot', scopes: ['newsroom'],
  }).kind).toBe('ready');
  db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({ revision: randomUUID(), values: {
    enabled: false, allowedModels: [], defaultModel: null, remote: { routes: [route], allowContext: false, allowHistoryOnly: true },
  } }));
  owner = await loginAgent(server.app, 'admin@akhbar.tv');
  const thread = (await owner.post(base + '/threads').set(web).send({ requestId: randomUUID() }).expect(201)).body.data;
  endpoint = base + '/threads/' + thread.id + '/speech';
  const journal = workspaceTurnJournal(db, workspaceScopeKey(db.getRow('users', 'usr-1')!.d), thread.id);
  turnId = journal.begin(randomUUID(), { ...route, input: 'سؤال خاص لا يُرسل' }).turn.id;
  journal.write(turnId, reply, 'complete');
});

afterEach(() => {
  vi.restoreAllMocks();
  server?.close();
});

it('offers cloud speech only with an eligible connection, policy, tariff and budget', async () => {
  const available = async () => (await owner.get(base + '/generation').expect(200)).body.data.cloudSpeech;
  configure({ textTariffs: [] });
  expect(await available()).toBeUndefined();
  configure({ monetaryBudgets: {} });
  expect(await available()).toBeUndefined();
  configure({ featureRoutes: { speech: modelId, assistant: null } });
  expect(await available()).toBeUndefined();
  configure();
  expect(await available()).toBe(true);
  server.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({ revision: randomUUID(), values: {
    enabled: false, allowedModels: [], defaultModel: null, remote: { routes: [route], allowContext: false },
  } }));
  expect(await available()).toBeUndefined();
  await post(review()).expect(403);
  expect(fetch).not.toHaveBeenCalled();
});

it('requires an authorized personal reply, a current USD ceiling and a budget before dispatch', async () => {
  await post(review()).expect(403);
  configure({ textTariffs: [] });
  await post(review()).expect(503);
  configure({ textTariffs: [{ ...tariff, validUntil: '2021-01-01T00:00:00Z' }] });
  await post(review()).expect(503);
  configure({ monetaryBudgets: {} });
  await post(review()).expect(503);
  configure({ monetaryBudgets: { USD: { daily: '0.1' } } });
  const rejected = speak((await post(review()).expect(200)).body.data);
  await post(rejected).expect(429);
  configure();
  const other = await loginAgent(server.app, 'editor@akhbar.tv');
  await other.post(endpoint).set(web).send(review()).expect(404);
  await post({ ...review(), text: 'نص من العميل' }).expect(400);
  await post(rejected).expect(409);
  expect(fetch).not.toHaveBeenCalled();
  expect(points()).toBe(0);
  expect(audits()).toHaveLength(0);
});

it('binds consent to the reviewing session, sends only the reply once and retains the unknown cost', async () => {
  configure();
  const data = (await post(review()).expect(200)).body.data;
  expect(data).toMatchObject({ text: reply, model: modelId, maximum: '0.2' });
  const accepted = speak(data);
  await post({ ...accepted, consent: false }).expect(400);
  await post({ ...accepted, confirmation: '0'.repeat(64) }).expect(409);
  const second = await loginAgent(server.app, 'admin@akhbar.tv');
  await second.post(endpoint).set(web).send(accepted).expect(409);
  expect(fetch).not.toHaveBeenCalled();
  expect(points()).toBe(0);
  vi.mocked(fetch).mockResolvedValueOnce(new Response(mp3, { headers: { 'Content-Type': 'audio/mpeg' } }));
  const audio = await post(accepted).expect(200).expect('Content-Type', /audio\/mpeg/).expect('Cache-Control', /no-store/);
  expect(audio.body).toEqual(mp3);
  await post(accepted).expect(409);
  expect(fetch).toHaveBeenCalledTimes(1);
  const [url, init] = vi.mocked(fetch).mock.calls[0];
  expect(url).toBe('https://api.openai.com/v1/audio/speech');
  expect(JSON.parse(String(init?.body))).toEqual({ input: reply, model: modelId, voice: 'coral', response_format: 'mp3' });
  expect(points()).toBe(1);
  expect(audits()).toHaveLength(1);
  expect(JSON.stringify(audits())).not.toContain(reply);
  expect(readAiMonetaryBudget(server.db, budgets).budgets[0]).toMatchObject({ unresolved: '0.2', remaining: '0.8' });
});

it('withholds invalid provider bytes and never retries a dispatched request', async () => {
  configure();
  const accepted = speak((await post(review()).expect(200)).body.data);
  vi.mocked(fetch).mockResolvedValueOnce(new Response(Buffer.concat([mp3, Buffer.from(secret)]), {
    headers: { 'Content-Type': 'audio/mpeg' },
  }));
  const failure = await post(accepted).expect(502);
  expect(failure.text).not.toContain(secret);
  await post(accepted).expect(409);
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(points()).toBe(1);
});
