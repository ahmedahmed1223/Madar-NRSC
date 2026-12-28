import { randomBytes, randomUUID } from 'node:crypto';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createAiBudget } from '../../src/server/aiBudget';
import { changeAiVault, readAiVaultMetadata } from '../../src/server/aiCredentialVault';
import { readAiMonetaryBudget } from '../../src/server/aiMonetaryBudget';
import { readAiServicePreferences } from '../../src/server/aiServicePreferences';
import type { AiServicePreferences } from '../../src/shared/aiServicePreferences';
import { createTestServer, loginAgent } from '../helpers';

const generateImage = vi.hoisted(() => vi.fn());
vi.mock('../../src/server/aiImageAdapter', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/server/aiImageAdapter')>(), generateImage,
}));

const endpoint = '/api/v1/ai-workspace/images';
const web = { 'X-NRCS-Client': 'web' };
const route = { provider: 'openai', model: 'gpt-image-2' } as const;
const review = { action: 'review', ...route, prompt: 'خلفية تجريبية خاصة لبساتين الزيتون وقت الغروب', aspect: '1:1' };
const reference = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGMQKK0EAAGXAP/XeyBSAAAAAElFTkSuQmCC';
const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAACXBIWXMAAAABAAAAAQBPJcTWAAAAEElEQVR4nGP4y8AARwzEcQCrMw/RBpGVewAAAABJRU5ErkJggg==';
const secret = 'synthetic-only-' + randomUUID();
const budgets = { USD: { daily: '1' } };
const tariff = {
  provider: route.provider, modelId: route.model, currency: 'USD', priceRef: 'synthetic',
  pricedAt: '2020-01-01T00:00:00Z', validUntil: '2099-01-01T00:00:00Z',
  inputPerMillion: '0', outputPerMillion: '0', maxChargePerAttempt: '0.2',
} as const;

let server: Awaited<ReturnType<typeof createTestServer>>;
let owner: Awaited<ReturnType<typeof loginAgent>>;
let defaults: AiServicePreferences;
const post = (body: object, actor = owner) => actor.post(endpoint).set(web).send(body);
const models = async () => (await owner.get(endpoint).expect(200)).body.data.models;
const points = () => createAiBudget(server.db, server.config.aiUsage).points('usr-1')?.daily.used;
const consents = () => server.db.listCollection('auditLogs').filter(row => row.d.actionType === 'AI_IMAGE_CONSENT');

function configure(overrides: Partial<AiServicePreferences> = {}) {
  const values = { ...defaults, featureRoutes: { images: [route] }, monetaryBudgets: budgets, textTariffs: [tariff], ...overrides };
  server.db.setMeta('integrations.aiGateway.servicePreferences.v1', JSON.stringify({ revision: randomUUID(), values }));
}

function remotePolicy(allowContext: boolean, allowChat = true) {
  const routes = allowChat ? [{ provider: 'openai', model: 'example-chat' }] : [];
  server.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({ revision: randomUUID(), values: {
    enabled: false, allowedModels: [], defaultModel: null, remote: { routes, allowContext, allowHistoryOnly: true },
  } }));
}

async function reviewed(input: typeof review & { reference?: string } = review, actor = owner) {
  const response = await post(input, actor).expect(200);
  const { requestKey, confirmation } = response.body.data;
  expect(requestKey).toEqual(expect.any(String));
  expect(confirmation).toEqual(expect.any(String));
  expect(response.text).not.toContain(secret);
  return { ...input, action: 'generate', consent: true, requestKey, confirmation };
}

beforeEach(async () => {
  generateImage.mockReset();
  vi.spyOn(globalThis, 'fetch').mockRejectedValue(new Error('No external requests'));
  server = await createTestServer({ STORED_SECRETS_KEY: randomBytes(32).toString('hex'), AI_PERSONAL_USAGE_SUMMARY_ENABLED: 'true' });
  const { db } = server;
  const admin = { userId: 'usr-1', sessionId: randomUUID(), databaseId: db.dbId };
  db.createSession(admin.sessionId, admin.userId, 3600000, undefined, undefined);
  const vault = readAiVaultMetadata(db, admin, () => true);
  if (vault.kind !== 'ready') throw new Error('Fixture vault unavailable');
  expect(changeAiVault(db, admin, () => true, {
    action: 'create', provider: 'openai', secret, expectedVersion: vault.version,
    selected: true, name: 'صور تجريبية', purpose: 'copilot', scopes: ['newsroom'],
  }).kind).toBe('ready');
  defaults = readAiServicePreferences(db, server.config).values;
  configure();
  remotePolicy(false);
  owner = await loginAgent(server.app, 'admin@akhbar.tv');
});

afterEach(() => {
  try { expect(fetch).not.toHaveBeenCalled(); }
  finally { vi.restoreAllMocks(); server?.close(); }
});

it('requires an enabled image route, metering and a current newsroom chat connection to the same provider', async () => {
  configure({ featureRoutes: {} });
  expect(await models()).toEqual([]);
  await post(review).expect(403);
  configure({ featureRoutes: { images: [route], assistant: null } });
  expect(await models()).toEqual([]);
  await post(review).expect(403);
  configure({ featureRoutes: { images: [route], assistant: {provider:'openai',model:'unavailable'} } });
  await post(review).expect(403);
  configure({ meteringEnabled: false, reportsEnabled: false });
  await post(review).expect(403);
  configure();
  expect(await models()).toEqual([{ ...route, reference: false }]);
  const approved = await reviewed();
  remotePolicy(false, false);
  await post(approved).expect(403);
  expect(generateImage).not.toHaveBeenCalled();
  expect(points()).toBe(0);
});

it('checks both media permissions again before sending a reviewed design', async () => {
  const { db } = server;
  const editor = await loginAgent(server.app, 'editor@akhbar.tv');
  const id = (await editor.get('/api/v1/auth/me').expect(200)).body.user.id;
  const grant = (...permissions: string[]) => {
    const row = db.getRow('users', id)!;
    db.writeRow('users', id, { ...row.d, customPermissions: ['news.view', 'news.edit_own', ...permissions] }, row.p, null);
  };
  grant('media.view', 'media.upload');
  const approved = await reviewed(review, editor);
  grant('media.view', '!media.upload');
  await post(approved, editor).expect(403);
  grant('!media.view', 'media.upload');
  await post(approved, editor).expect(403);
  expect(generateImage).not.toHaveBeenCalled();
  expect(consents()).toHaveLength(0);
});

it('refuses reference images without context permission and binds the review to the exact image', async () => {
  await post({ ...review, reference }).expect(403);
  remotePolicy(true);
  expect(await models()).toEqual([{ ...route, reference: true }]);
  await post({ ...review, reference: 'https://example.invalid/image.png' }).expect(400);
  const approved = await reviewed({ ...review, reference });
  await post({ ...approved, reference: image }).expect(409);
  remotePolicy(false);
  await post(approved).expect(403);
  expect(generateImage).not.toHaveBeenCalled();
  expect(points()).toBe(0);
});

it('rejects an unaffordable attempt before dispatch, points or consent logging', async () => {
  configure({ textTariffs: [] });
  await post(review).expect(503);
  configure({ monetaryBudgets: { USD: { daily: '0.1' } } });
  const approved = await reviewed();
  await post(approved).expect(429);
  expect(generateImage).not.toHaveBeenCalled();
  expect(points()).toBe(0);
  expect(consents()).toHaveLength(0);
});

it('allows a text-only design without context and does not retry a failed dispatch', async () => {
  const approved = await reviewed();
  generateImage.mockRejectedValueOnce(new Error(secret));
  const failure = await post(approved).expect(502);
  expect(failure.text).not.toContain(secret);
  await post(approved).expect(409);
  expect(generateImage).toHaveBeenCalledTimes(1);
  expect(generateImage.mock.calls[0][0].reference).toBeUndefined();
  expect(points()).toBe(1);
});

it('sends the reviewed request once in its original session and keeps private inputs out of the audit log', async () => {
  remotePolicy(true);
  const approved = await reviewed({ ...review, reference });
  await post({ ...approved, consent: false }).expect(400);
  await post({ ...approved, prompt: 'تغيير بعد المراجعة' }).expect(409);
  const other = await loginAgent(server.app, 'admin@akhbar.tv');
  await post(approved, other).expect(409);
  expect(generateImage).not.toHaveBeenCalled();
  expect(points()).toBe(0);
  generateImage.mockResolvedValueOnce(image);
  const result = await post(approved).expect(200).expect('Cache-Control', /no-store/);
  expect(result.body.data.image).toBe(image);
  expect(result.text).not.toContain(secret);
  await post(approved).expect(409);
  expect(generateImage).toHaveBeenCalledTimes(1);
  expect(generateImage).toHaveBeenCalledWith({
    ...route, apiKey: secret, prompt: review.prompt, reference, aspect: review.aspect, signal: expect.any(AbortSignal),
  });
  expect(points()).toBe(1);
  expect(readAiMonetaryBudget(server.db, budgets).budgets[0]).toMatchObject({ unresolved: '0.2', remaining: '0.8' });
  expect(consents()).toHaveLength(1);
  const audit = JSON.stringify(server.db.listCollection('auditLogs'));
  for (const value of [review.prompt, secret, reference, image]) expect(audit).not.toContain(value);
});
