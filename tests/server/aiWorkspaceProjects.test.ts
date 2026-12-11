import express, { type Express } from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { sessionMiddleware } from '../../src/server/auth';
import { BusinessWriteError } from '../../src/server/postgres/businessCommands';
import { aiWorkspaceProjectsRouter, resolveInheritedWorkspaceProjectInstructions } from '../../src/server/aiWorkspace/projects';
import { createTestServer } from '../helpers';

const base = '/api/v1/ai-workspace/projects';
const headers = { 'X-NRCS-Client': 'web' };
let server: Awaited<ReturnType<typeof createTestServer>>;
let app: Express;
let ownerCookie: string;
let editorCookie: string;
let viewerCookie: string;
let outsiderCookie: string;

function fixtureUser(id: string, stationId: string) {
  const row = server.db.getRow('users', id)!;
  server.db.writeRow('users', id, { ...row.d, stationId, departmentId: 'production',
    customPermissions: ['episodes.view', 'programs.view'] }, row.p, null);
  return row.d;
}

function moduleMode(state: 'everyone' | 'disabled') {
  const row = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', { ...row.d, stations: [
    { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
  ], moduleAccess: { ...row.d.moduleAccess, aiWorkspace: { mode: state }, programmeAi: { mode: 'everyone' } } }, row.p, null);
}

async function loginCookie(email: string) {
  const response = await request(server.app).post('/api/v1/auth/login').set(headers).send({ email, password: 'Madar@Demo2026' });
  expect(response.status).toBe(200);
  const cookieHeader = response.headers['set-cookie'];
  const cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
  if (!cookie) throw new Error('Login fixture did not return a session cookie');
  return cookie.split(';')[0];
}

function actor(cookie: string) {
  return {
    get: (path: string) => request(app).get(path).set('Cookie', cookie),
    post: (path: string) => request(app).post(path).set('Cookie', cookie).set(headers),
    put: (path: string) => request(app).put(path).set('Cookie', cookie).set(headers),
  };
}

beforeAll(async () => {
  server = await createTestServer();
  moduleMode('everyone');
  const owner = fixtureUser('usr-4', 'gaza');
  fixtureUser('usr-2', 'gaza');
  fixtureUser('usr-5', 'gaza');
  fixtureUser('usr-7', 'beirut');
  for (const role of server.db.listCollection('roles').filter(row => ['PRODUCER', 'EDITOR', 'PRESENTER'].includes(row.d.roleCode))) {
    server.db.writeRow('roles', role.id, { ...role.d, screens: ['episodes', 'news', 'wires'] }, role.p, null);
  }
  server.db.writeRow('programs', 'aw03-program', { id: 'aw03-program', name: 'برنامج تجريبي', stationId: 'gaza' }, 0, null);
  server.db.writeRow('episodes', 'aw03-episode', { id: 'aw03-episode', title: 'حلقة تجريبية', programId: 'aw03-program',
    stationId: 'gaza' }, 0, null);

  ownerCookie = await loginCookie('producer@akhbar.tv');
  editorCookie = await loginCookie('editor@akhbar.tv');
  viewerCookie = await loginCookie('presenter@akhbar.tv');
  outsiderCookie = await loginCookie('media@akhbar.tv');
  app = express();
  app.use(express.json());
  app.use(sessionMiddleware(server.db, server.config));
  app.get('/test/inherited/:id', (req, res) => {
    const data = server.db.transaction(() => resolveInheritedWorkspaceProjectInstructions(server.db, req, req.params.id));
    res.json({ data: data ?? null });
  });
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectsRouter(server.db));
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof BusinessWriteError) { res.status(error.status).json({ success: false, error: error.message, code: error.code }); return; }
    next(error);
  });
});

afterAll(() => server?.close());

it('keeps personal projects owner-only and blocks them while the AI workspace is disabled', async () => {
  const input = { requestId: '6846ddc7-ef62-4c25-8c19-676165194f0e', title: 'مشروع خاص', scope: 'PERSONAL' };
  const created = await actor(ownerCookie).post(base).send(input);
  expect(created.status).toBe(201);
  const replay = await actor(ownerCookie).post(base).send(input);
  expect(replay.status).toBe(200);
  expect(replay.body.data.id).toBe(created.body.data.id);
  expect((await actor(ownerCookie).post(base).send({ ...input, title: 'عنوان مختلف' })).status).toBe(409);
  const path = base + '/' + created.body.data.id;
  expect((await actor(outsiderCookie).get(path)).status).toBe(404);
  expect((await actor(ownerCookie).get(base)).body.data).toHaveLength(1);
  expect((await request(server.app).get('/api/v1/data').set('Cookie', ownerCookie)).text).not.toContain(input.title);
  moduleMode('disabled');
  expect((await actor(ownerCookie).get(path)).status).toBe(403);
  moduleMode('everyone');
});

it('creates shared projects with current program and episode bindings, then grants only named roles', async () => {
  const create = await actor(ownerCookie).post(base).send({ requestId: '69e2e17e-12d9-47b7-9b3f-9ca37a58063c',
    title: 'مشروع حلقة', scope: 'SHARED', programId: 'aw03-program', episodeId: 'aw03-episode' });
  expect(create.status).toBe(201);
  expect(create.body.data).toMatchObject({ scope: 'SHARED', programId: 'aw03-program', episodeId: 'aw03-episode', version: 1 });
  const path = base + '/' + create.body.data.id;
  expect((await actor(editorCookie).get(path)).status).toBe(404);
  const membership = await actor(ownerCookie).put(path + '/members').send({ version: 1, members: [
    { userId: 'usr-2', role: 'EDITOR' }, { userId: 'usr-5', role: 'VIEWER' },
  ] });
  expect(membership.status).toBe(200);
  expect(membership.body.data).toMatchObject({ version: 2, members: [
    { userId: 'usr-2', role: 'EDITOR' }, { userId: 'usr-5', role: 'VIEWER' },
  ] });
  expect((await actor(editorCookie).get(path)).status).toBe(200);
  expect((await actor(viewerCookie).get(path)).status).toBe(200);
  expect((await actor(outsiderCookie).get(path)).status).toBe(404);
  expect((await actor(ownerCookie).post(base).send({ requestId: 'a898a301-587c-46ac-95d3-59876f7053c5',
    title: 'ربط غير متطابق', scope: 'PERSONAL', programId: 'aw03-program', episodeId: 'missing-episode' })).status).toBe(404);
  expect((await actor(ownerCookie).post(base).send({ requestId: 'f4d1389f-2bc4-4325-a23e-cc07654bdcab',
    title: 'برنامج خاطئ', scope: 'PERSONAL', programId: 'other-program', episodeId: 'aw03-episode' })).status).toBe(400);
  expect((await actor(ownerCookie).put(path + '/members').send({ version: 2, members: [
    { userId: 'usr-7', role: 'VIEWER' },
  ] })).status).toBe(400);
});

it('supports owner/editor instruction versions and local preview while viewers remain read-only', async () => {
  const created = await actor(ownerCookie).post(base).send({ requestId: 'e562be14-00c3-4789-aeb5-aead4ebea9b3',
    title: 'تعليمات المشروع', scope: 'SHARED' });
  const path = base + '/' + created.body.data.id;
  await actor(ownerCookie).put(path + '/members').send({ version: 1, members: [
    { userId: 'usr-2', role: 'EDITOR' }, { userId: 'usr-5', role: 'VIEWER' },
  ] });
  const text = 'اكتب بلغة واضحة. لا تُرسل هذه التعليمات إلى أي مزوّد.';
  const preview = await actor(editorCookie).post(path + '/instructions/preview').send({ text });
  expect(preview.status).toBe(200);
  expect(preview.body.data).toMatchObject({ preview: text, characterCount: text.length, persisted: false, sentToProvider: false });
  const saved = await actor(editorCookie).put(path + '/instructions').send({ version: 0, text });
  expect(saved.status).toBe(200);
  expect(saved.body.data).toMatchObject({ version: 1, text });
  const revised = await actor(editorCookie).put(path + '/instructions').send({ version: 1, text: 'تعليمات منقحة.' });
  expect(revised.body.data.version).toBe(2);
  expect((await actor(viewerCookie).post(path + '/instructions/preview').send({ version: 1 })).body.data.preview).toBe(text);
  expect((await actor(editorCookie).put(path + '/instructions').send({ version: 1, text: 'نص متعارض' })).status).toBe(409);
  expect((await actor(viewerCookie).put(path + '/instructions').send({ version: 1, text: 'تعديل غير مسموح' })).status).toBe(403);
  expect((await actor(viewerCookie).post(path + '/instructions/preview').send({ text })).status).toBe(200);
  expect((await actor(outsiderCookie).get(path + '/instructions')).status).toBe(404);
  const read = await actor(ownerCookie).get(path + '/instructions');
  expect(read.body.data).toMatchObject({ version: 2, text: 'تعليمات منقحة.', versions: [{ version: 1, text }, { version: 2, text: 'تعليمات منقحة.' }] });
});

it('rechecks station scope for shared access after a member is moved', async () => {
  const created = await actor(ownerCookie).post(base).send({ requestId: '31c98a55-adcf-45aa-ae10-427da292de42',
    title: 'مشروع محطة غزة', scope: 'SHARED' });
  const path = base + '/' + created.body.data.id;
  await actor(ownerCookie).put(path + '/members').send({ version: 1, members: [{ userId: 'usr-2', role: 'VIEWER' }] });
  const user = server.db.getRow('users', 'usr-2')!;
  try {
    server.db.writeRow('users', user.id, { ...user.d, stationId: 'beirut' }, user.p, null);
    expect((await actor(editorCookie).get(path)).status).toBe(404);
  } finally {
    server.db.writeRow('users', user.id, user.d, user.p, null);
  }
  expect((await actor(editorCookie).get(path)).status).toBe(200);
});

it('inherits program instructions only with current read access to both same-program projects', async () => {
  const parentResponse = await actor(ownerCookie).post(base).send({ requestId: '2e4ebfea-c7de-4db2-9ec3-bd753c7396ba',
    title: 'مشروع البرنامج', scope: 'SHARED', programId: 'aw03-program' });
  expect(parentResponse.status).toBe(201);
  const parent = parentResponse.body.data;
  const parentPath = `${base}/${parent.id}`;
  const saved = await actor(ownerCookie).put(parentPath + '/instructions').send({ version: 0, text: 'توجيهات البرنامج المعتمدة.' });
  expect(saved.status).toBe(200);
  const childResponse = await actor(ownerCookie).post(base).send({ requestId: '395e9bb1-a314-4603-a995-28ccb8345066',
    title: 'مشروع الحلقة', scope: 'SHARED', programId: 'aw03-program', episodeId: 'aw03-episode', parentProjectId: parent.id });
  expect(childResponse.status).toBe(201);
  const child = childResponse.body.data;
  expect(child.parentProjectId).toBe(parent.id);
  const childPath = `${base}/${child.id}`;
  await actor(ownerCookie).put(childPath + '/members').send({ version: 1, members: [{ userId: 'usr-2', role: 'EDITOR' }] });

  const inherited = (cookie: string) => actor(cookie).get(`/test/inherited/${child.id}`);
  expect((await inherited(ownerCookie)).body.data).toMatchObject({ projectId: parent.id, version: 1, text: 'توجيهات البرنامج المعتمدة.' });
  expect((await inherited(editorCookie)).body.data).toBeNull();

  await actor(ownerCookie).put(parentPath + '/members').send({ version: 1, members: [{ userId: 'usr-2', role: 'VIEWER' }] });
  expect((await inherited(editorCookie)).body.data).toMatchObject({ projectId: parent.id, text: 'توجيهات البرنامج المعتمدة.' });
  await actor(ownerCookie).put(parentPath + '/members').send({ version: 2, members: [] });
  expect((await inherited(editorCookie)).body.data).toBeNull();

  await actor(ownerCookie).put(childPath + '/members').send({ version: 2, members: [] });
  expect((await inherited(editorCookie)).status).toBe(404);
});

it('rejects parent projects from another program or another episode', async () => {
  server.db.writeRow('programs', 'aw03-other-program', { id: 'aw03-other-program', name: 'برنامج آخر', stationId: 'gaza' }, 0, null);
  const otherProgram = await actor(ownerCookie).post(base).send({ requestId: '41d7f81e-43a4-4200-8a92-5751c486c88a',
    title: 'مشروع برنامج آخر', scope: 'PERSONAL', programId: 'aw03-other-program' });
  expect(otherProgram.status).toBe(201);
  const response = await actor(ownerCookie).post(base).send({ requestId: '7cf971aa-c6bb-41a0-969c-28f4541ce645',
    title: 'حلقة بربط خاطئ', scope: 'PERSONAL', programId: 'aw03-program', episodeId: 'aw03-episode', parentProjectId: otherProgram.body.data.id });
  expect(response.status).toBe(400);

  const episodeProject = await actor(ownerCookie).post(base).send({ requestId: '4e61b87f-9608-4609-a83d-e93e01bdc04e',
    title: 'مشروع حلقة وسيط', scope: 'PERSONAL', programId: 'aw03-program', episodeId: 'aw03-episode' });
  expect(episodeProject.status).toBe(201);
  const anotherEpisode = await actor(ownerCookie).post(base).send({ requestId: '1b0ee644-8d54-43a8-8d11-781ce6acb717',
    title: 'مشروع حلقة تابع', scope: 'PERSONAL', programId: 'aw03-program', episodeId: 'aw03-episode', parentProjectId: episodeProject.body.data.id });
  expect(anotherEpisode.status).toBe(400);
});
