import { randomUUID } from 'node:crypto';
import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { aiWorkspaceLocalSettingsRouter, localWorkspaceServiceCloudDisabled, readLocalWorkspacePolicy } from '../../src/server/aiWorkspace/localSettings';
import { buildAuthContext } from '../../src/server/auth';
import type { User } from '../../src/types';
import { createTestServer } from '../helpers';

const url = '/api/v1/admin/ai/workspace-local-settings';
let server: Awaited<ReturnType<typeof createTestServer>>;
let app: Express;
let cloudDisabled = false;
let adminId = '';
let editorId = '';
let adminSession = '';
let editorSession = '';
const checkModel = vi.fn(async (_model: string) => {});
const transport = vi.fn((_config: unknown) => ({ checkModel, stream: async function* () {} }));
const client = (userId: string) => ({
  get: () => request(app).get(url).set('x-test-user', userId),
  put: () => request(app).put(url).set('x-test-user', userId),
  post: (path = '') => request(app).post(url + path).set('x-test-user', userId),
});

beforeAll(async () => {
  server = await createTestServer();
  const byEmail = (email: string) => server.db.listCollection('users').find(row => row.d.email === email)!.d as User;
  adminId = byEmail('admin@akhbar.tv').id; editorId = byEmail('editor@akhbar.tv').id;
  adminSession = randomUUID(); editorSession = randomUUID();
  server.db.createSession(adminSession, adminId, 3_600_000, undefined, undefined);
  server.db.createSession(editorSession, editorId, 3_600_000, undefined, undefined);
  app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const userId = req.header('x-test-user');
    const sessionId = userId === adminId ? adminSession : userId === editorId ? editorSession : undefined;
    const row = userId ? server.db.getRow('users', userId) : undefined;
    if (row && sessionId) req.auth = buildAuthContext(server.db, row.d as User, sessionId);
    next();
  });
  app.use(aiWorkspaceLocalSettingsRouter(server.db, { serviceCloudDisabled: () => cloudDisabled, transport: transport as never }));
});
afterAll(() => server?.close());

it('defaults disabled, requires the independent cloud-disabled signal, and saves a bounded local allowlist with CAS', async () => {
  cloudDisabled = false;
  const initial = await client(adminId).get().expect(200);
  expect(initial.body.data.policy).toEqual({ revision: null, enabled: false, allowedModels: [], defaultModel: null });
  expect(initial.body.data.serviceCloudDisabled).toBe(false);
  const values = { enabled: true, allowedModels: ['qwen3:8b', 'llama3.2:3b'], defaultModel: 'qwen3:8b' };
  const input = { expectedVersion: initial.body.data.version, values };
  expect((await client(adminId).put().send(input)).body.code).toBe('LOCAL_AI_CLOUD_NOT_DISABLED');
  expect(readLocalWorkspacePolicy(server.db).enabled).toBe(false);

  cloudDisabled = true;
  const saved = await client(adminId).put().send(input).expect(200);
  expect(saved.body.data).toMatchObject({ serviceCloudDisabled: true, policy: { enabled: true, allowedModels: values.allowedModels, defaultModel: 'qwen3:8b' } });
  expect(server.db.transaction(() => readLocalWorkspacePolicy(server.db, true))).toMatchObject(values);
  expect((await client(adminId).put().send(input)).body.code).toBe('LOCAL_AI_SETTINGS_CHANGED');

  const changed = await client(adminId).put().send({ expectedVersion: saved.body.data.version,
    values: { enabled: false, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b' } }).expect(200);
  expect(changed.body.data.policy.enabled).toBe(false);
});

it('rejects URLs, remote repository paths, duplicate models, and defaults outside the exact allowlist', async () => {
  cloudDisabled = true;
  const current = await client(adminId).get().expect(200);
  const expectedVersion = current.body.data.version;
  for (const values of [
    { enabled: true, allowedModels: ['http://127.0.0.1'], defaultModel: 'http://127.0.0.1' },
    { enabled: true, allowedModels: ['org/model:latest'], defaultModel: 'org/model:latest' },
    { enabled: true, allowedModels: ['qwen:8b', 'qwen:8b'], defaultModel: 'qwen:8b' },
    { enabled: true, allowedModels: ['qwen:8b'], defaultModel: 'llama:3b' },
  ]) expect((await client(adminId).put().send({ expectedVersion, values })).status).toBe(400);
  expect((await client(editorId).get()).status).toBe(403);
  expect((await client(editorId).put().send({ expectedVersion, values: { enabled: false, allowedModels: [], defaultModel: null } })).status).toBe(403);
});

it('accepts only an explicit deployment cloud-disabled environment value', () => {
  expect(localWorkspaceServiceCloudDisabled('true')).toBe(true);
  expect(localWorkspaceServiceCloudDisabled('TRUE')).toBe(true);
  expect(localWorkspaceServiceCloudDisabled('1')).toBe(true);
  expect(localWorkspaceServiceCloudDisabled('false')).toBe(false);
  expect(localWorkspaceServiceCloudDisabled(undefined)).toBe(false);
});

it('checks only a saved allowlisted model on explicit POST, sanitizes outcomes, and revalidates state', async () => {
  cloudDisabled = false;
  checkModel.mockClear(); transport.mockClear();
  const noCloud = await client(adminId).get().expect(200);
  expect((await client(adminId).post('/check').send({ expectedVersion: noCloud.body.data.version, model: 'qwen3:8b' })).body.code).toBe('LOCAL_AI_CLOUD_NOT_DISABLED');
  expect(checkModel).not.toHaveBeenCalled();

  cloudDisabled = true;
  const current = await client(adminId).get().expect(200);
  const saved = await client(adminId).put().send({ expectedVersion: current.body.data.version,
    values: { enabled: false, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b' } }).expect(200);
  const checkBody = { expectedVersion: saved.body.data.version, model: 'qwen3:8b' };
  const verified = await client(adminId).post('/check').send(checkBody).expect(200);
  expect(verified.body.data).toMatchObject({ model: 'qwen3:8b', status: 'available' });
  expect(verified.headers['cache-control']).toBe('no-store');
  expect(transport).toHaveBeenCalledWith(expect.objectContaining({ enabled: false, cloudDisabled: true, models: ['qwen3:8b'] }));
  expect(checkModel).toHaveBeenCalledWith('qwen3:8b');

  checkModel.mockClear();
  expect((await client(adminId).post('/check').send({ ...checkBody, expectedVersion: '0'.repeat(64) })).status).toBe(409);
  expect((await client(adminId).post('/check').send({ ...checkBody, model: 'not-allowed:1b' })).status).toBe(400);
  expect((await client(editorId).post('/check').send(checkBody)).status).toBe(403);
  expect(checkModel).not.toHaveBeenCalled();

  checkModel.mockRejectedValueOnce(new Error('LOCAL_OLLAMA_UNAVAILABLE'));
  const unavailable = await client(adminId).post('/check').send(checkBody).expect(503);
  expect(unavailable.body.code).toBe('LOCAL_AI_CHECK_UNAVAILABLE');
  expect(JSON.stringify(unavailable.body)).not.toContain('127.0.0.1');

  checkModel.mockImplementationOnce(async () => { cloudDisabled = false; });
  const changedDuringCheck = await client(adminId).post('/check').send(checkBody).expect(409);
  expect(changedDuringCheck.body.code).toBe('LOCAL_AI_CLOUD_NOT_DISABLED');

  cloudDisabled = true;
  checkModel.mockImplementationOnce(async () => {
    server.db.transaction(() => server.db.setMeta('integrations.aiWorkspace.localPolicy.v1', JSON.stringify({ revision: randomUUID(), values: {
      enabled: false, allowedModels: ['qwen3:8b'], defaultModel: 'qwen3:8b',
    } })));
  });
  const changedPolicy = await client(adminId).post('/check').send(checkBody).expect(409);
  expect(changedPolicy.body.code).toBe('LOCAL_AI_SETTINGS_CHANGED');

  const refreshed = await client(adminId).get().expect(200);
  const refreshedBody = { expectedVersion: refreshed.body.data.version, model: 'qwen3:8b' };
  checkModel.mockImplementationOnce(async () => { server.db.deleteSession(adminSession); });
  const expiredSession = await client(adminId).post('/check').send(refreshedBody).expect(403);
  expect(expiredSession.body.code).toBe('FORBIDDEN');
});
