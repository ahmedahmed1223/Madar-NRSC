import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { requireAuth, sessionMiddleware } from '../../src/server/auth';
import { aiWorkspaceProjectMemoryRouter, readWorkspaceProjectMemory } from '../../src/server/aiWorkspace/projectMemory';
import { aiWorkspaceProjectsRouter } from '../../src/server/aiWorkspace/projects';
import { BusinessWriteError } from '../../src/server/postgres/businessCommands';
import { createTestServer } from '../helpers';

const projects = '/api/v1/ai-workspace/projects';
const headers = { 'X-NRCS-Client': 'web' };
let server: Awaited<ReturnType<typeof createTestServer>>;
let app: express.Express;
let owner: ReturnType<typeof client>;
let editor: ReturnType<typeof client>;
let viewer: ReturnType<typeof client>;
let outsider: ReturnType<typeof client>;
let ownerCookie: string;

async function login(email: string) {
  const response = await request(server.app).post('/api/v1/auth/login').set(headers).send({ email, password: 'Madar@Demo2026' });
  expect(response.status).toBe(200);
  const cookieHeader = response.headers['set-cookie'];
  const cookie = Array.isArray(cookieHeader) ? cookieHeader[0] : cookieHeader;
  if (!cookie) throw new Error('Login fixture did not return a session cookie');
  return cookie.split(';')[0];
}

function client(cookie: string) {
  const call = (method: 'get' | 'post' | 'put' | 'patch' | 'delete', path: string) => request(app)[method](path).set('Cookie', cookie);
  return {
    get: (path: string) => call('get', path), post: (path: string) => call('post', path).set(headers),
    put: (path: string) => call('put', path).set(headers), patch: (path: string) => call('patch', path).set(headers),
    delete: (path: string) => call('delete', path).set(headers),
  };
}

function moduleMode() {
  const row = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', { ...row.d,
    stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    moduleAccess: { ...row.d.moduleAccess, aiWorkspace: { mode: 'everyone' }, programmeAi: { mode: 'everyone' } },
  }, row.p, null);
  for (const [id, stationId] of [['usr-4', 'gaza'], ['usr-2', 'gaza'], ['usr-5', 'gaza'], ['usr-7', 'beirut']]) {
    const user = server.db.getRow('users', id)!;
    server.db.writeRow('users', id, { ...user.d, stationId, departmentId: 'production', customPermissions: ['episodes.view', 'programs.view'] }, user.p, null);
  }
  for (const role of server.db.listCollection('roles').filter(row => ['PRODUCER', 'EDITOR', 'PRESENTER'].includes(row.d.roleCode))) {
    server.db.writeRow('roles', role.id, { ...role.d, screens: ['episodes', 'news', 'wires'] }, role.p, null);
  }
  server.db.writeRow('programs', 'project-memory-program', { id: 'project-memory-program', name: 'برنامج الذاكرة', stationId: 'gaza' }, 0, null);
  server.db.writeRow('episodes', 'project-memory-episode', { id: 'project-memory-episode', title: 'حلقة الذاكرة', programId: 'project-memory-program', stationId: 'gaza' }, 0, null);
}

beforeAll(async () => {
  server = await createTestServer();
  moduleMode();
  app = express();
  app.use(express.json());
  app.use(sessionMiddleware(server.db, server.config));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectsRouter(server.db));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectMemoryRouter(server.db));
  app.get('/test/project-memory/:id', requireAuth, (req, res) => {
    const id = Array.isArray(req.params.id) ? req.params.id[0] ?? '' : req.params.id;
    const data = server.db.transaction(() => readWorkspaceProjectMemory(server.db, req, id));
    res.json({ data });
  });
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof BusinessWriteError) { res.status(error.status).json({ success: false, error: error.message, code: error.code }); return; }
    next(error);
  });
  ownerCookie = await login('producer@akhbar.tv');
  owner = client(ownerCookie);
  editor = client(await login('editor@akhbar.tv'));
  viewer = client(await login('presenter@akhbar.tv'));
  outsider = client(await login('media@akhbar.tv'));
});

afterAll(() => server?.close());

async function makeProgramProject(requestId: string, title = 'مشروع الذاكرة') {
  const result = await owner.post(projects).send({ requestId, title, scope: 'SHARED', programId: 'project-memory-program' });
  expect(result.status).toBe(201);
  return result.body.data;
}

async function makeEpisodeProject(parentProjectId: string, requestId: string) {
  const result = await owner.post(projects).send({ requestId, title: 'مشروع الحلقة', scope: 'SHARED',
    programId: 'project-memory-program', episodeId: 'project-memory-episode', parentProjectId });
  expect(result.status).toBe(201);
  return result.body.data;
}

async function member(projectId: string, userId: string, role: 'EDITOR' | 'VIEWER') {
  const current = (await owner.get(`${projects}/${projectId}`)).body.data;
  const members = new Map<string, 'EDITOR' | 'VIEWER'>(current.members.map((value: { userId: string; role: 'EDITOR' | 'VIEWER' }) => [value.userId, value.role]));
  members.set(userId, role);
  const result = await owner.put(`${projects}/${projectId}/members`).send({ version: current.version,
    members: [...members].map(([id, memberRole]) => ({ userId: id, role: memberRole })) });
  expect(result.status).toBe(200);
}

it('enforces project role ACL, version CAS, and isolates memory by project', async () => {
  const project = await makeProgramProject('2da1db34-8700-4c8f-bd22-617c78efea7b');
  const other = await makeProgramProject('3be22c9f-5bdc-4cbb-a160-ecb191e2b3ec', 'مشروع آخر');
  await member(project.id, 'usr-2', 'EDITOR');
  await member(project.id, 'usr-5', 'VIEWER');
  expect((await owner.get(`${projects}/${project.id}`)).body.data.members.some((value: { userId: string; role: string }) => value.userId === 'usr-2' && value.role === 'EDITOR')).toBe(true);
  const path = `${projects}/${project.id}/memory`;
  const mounted = await request(server.app).get(path).set('Cookie', ownerCookie);
  expect(mounted.status).toBe(200);
  expect(mounted.headers['cache-control']).toContain('private');
  const added = await owner.post(path).send({ version: 0, key: 'اسم البرنامج', text: 'برنامج إذاعي أسبوعي.' });
  expect(added.status).toBe(201);
  expect(added.body.data).toMatchObject({ kind: 'project', label: 'مشروع الذاكرة', version: 1, canEdit: true,
    items: [{ key: 'اسم البرنامج', text: 'برنامج إذاعي أسبوعي.', enabled: true }] });
  expect((await owner.get(`${projects}/${other.id}/memory`)).body.data.scopes[0].items).toEqual([]);
  expect((await editor.get(`${projects}/${project.id}`)).status).toBe(200);
  const editorRead = await editor.get(path);
  expect(editorRead.status, JSON.stringify(editorRead.body)).toBe(200);
  expect(editorRead.body.data.scopes[0]).toMatchObject({ canEdit: true, version: 1 });
  expect((await editor.post(path).send({ version: 1, key: 'ملاحظة المحرر', text: 'راجع التهجئة.' })).status).toBe(201);
  expect((await viewer.get(path)).body.data.scopes[0]).toMatchObject({ canEdit: false, version: 2 });
  expect((await viewer.post(path).send({ version: 2, key: 'محاولة', text: 'غير مسموح.' })).status).toBe(403);
  expect((await outsider.get(path)).status).toBe(404);
  expect((await owner.post(path).send({ version: 0, key: 'نسخة قديمة', text: 'تعارض.' })).status).toBe(409);
  expect((await owner.post(path).send({ version: 2, kind: 'station', key: 'نطاق مزيف', text: 'مرفوض.' })).status).toBe(400);

  const item = added.body.data.items[0];
  expect((await owner.patch(`${path}/${item.id}`).send({ version: 1, enabled: false })).status).toBe(409);
  const edited = await owner.patch(`${path}/${item.id}`).send({ version: 2, key: 'نمط الحلقات', enabled: false });
  expect(edited.status).toBe(200);
  expect(edited.body.data.version).toBe(3);
  expect(edited.body.data.items.find((value: { id: string }) => value.id === item.id)).toMatchObject({ key: 'نمط الحلقات', enabled: false });
  const reused = await owner.post(path).send({ version: 3, key: 'اسم البرنامج', text: 'عنوان سابق أصبح متاحًا.' });
  expect(reused.status).toBe(201);
  const reusedItem = reused.body.data.items.find((value: { key: string }) => value.key === 'اسم البرنامج');
  expect(reusedItem.id).not.toBe(item.id);
  expect((await owner.post(path).send({ version: 4, key: '  نمط الحلقات ', text: 'عنوان مكرر.' })).status).toBe(409);
  expect((await owner.patch(`${path}/${reusedItem.id}`).send({ version: 2, enabled: false })).status).toBe(409);
  const reusedEdited = await owner.patch(`${path}/${reusedItem.id}`).send({ version: 4, enabled: false });
  expect(reusedEdited.body.data.version).toBe(5);
  expect((await owner.delete(`${path}/${reusedItem.id}`).send({ version: 4 })).status).toBe(409);
  const removed = await owner.delete(`${path}/${reusedItem.id}`).send({ version: 5 });
  expect(removed.body.data.version).toBe(6);
  expect(removed.body.data.items.some((value: { id: string }) => value.id === reusedItem.id)).toBe(false);
  expect(removed.body.data.items.some((value: { id: string }) => value.id === item.id)).toBe(true);

  const active = await owner.post(path).send({ version: 6, key: 'نص خاص', text: 'لا يظهر في السجل العام أو مشروع آخر.' });
  expect(active.status).toBe(201);
  await member(project.id, 'usr-2', 'VIEWER');
  expect((await editor.get(path)).status).toBe(200);
  expect((await editor.post(path).send({ version: 7, key: 'بعد سحب التحرير', text: 'ممنوع.' })).status).toBe(403);
  await member(project.id, 'usr-2', 'EDITOR');
  const audit = server.db.listCollection('auditLogs').filter(row => row.d.targetId === project.id && row.d.targetEntity === 'AI_WORKSPACE_MEMORY');
  expect(audit).toHaveLength(7);
  for (const row of audit) {
    expect(row.d.severity).toBe('INFO');
    expect(row.d.details).toMatch(/الإصدار [1-7]$/);
    expect(row.d.ipAddress).not.toBe('unknown');
  }
  expect(JSON.stringify(audit)).not.toContain('لا يظهر في السجل العام');
});

it('inherits only the matching programme project that the actor can read now', async () => {
  const parent = await makeProgramProject('daf0faf1-3166-496b-8fbf-11fd059ce126', 'ذاكرة البرنامج');
  const child = await makeEpisodeProject(parent.id, '90c9429e-40c9-4bd6-a8cb-422a02bbc8c1');
  await member(parent.id, 'usr-2', 'EDITOR');
  await member(child.id, 'usr-2', 'EDITOR');
  expect((await owner.post(`${projects}/${parent.id}/memory`).send({ version: 0, key: 'وقت البث', text: 'مساء الجمعة.' })).status).toBe(201);
  expect((await owner.post(`${projects}/${child.id}/memory`).send({ version: 0, key: 'ضيف الحلقة', text: 'تأكيد الموعد قبل التسجيل.' })).status).toBe(201);

  const sources = (await editor.get(`/test/project-memory/${child.id}`)).body.data.sources;
  expect(sources).toHaveLength(2);
  expect(sources.map((source: { scope: string }) => source.scope)).toEqual(['project', 'programme']);
  expect(sources[0].items).toMatchObject([{ key: 'ضيف الحلقة' }]);
  expect(sources[1].items).toMatchObject([{ key: 'وقت البث' }]);

  // Another episode can inherit the same permanent programme without inheriting its sibling.
  server.db.writeRow('episodes', 'second-episode', { id: 'second-episode', title: 'الحلقة الثانية',
    programId: 'project-memory-program', stationId: 'gaza' }, 0, null);
  const second = await owner.post(projects).send({ requestId: '94ab000f-3261-4788-9d0f-3d15fab1f177',
    title: 'مشروع حلقة ثانية', scope: 'SHARED', episodeId: 'second-episode', parentProjectId: parent.id });
  expect(second.status).toBe(201);
  const secondId = second.body.data.id;
  expect((await editor.get(`/test/project-memory/${secondId}`)).status).toBe(404);
  const sibling = await owner.get(`/test/project-memory/${secondId}`);
  expect(sibling.body.data.sources).toMatchObject([
    { scope: 'project', projectId: secondId, items: [] },
    { scope: 'programme', projectId: parent.id, items: [{ key: 'وقت البث' }] },
  ]);
  expect((await owner.get(`/test/project-memory/${parent.id}`)).body.data.sources).toMatchObject([
    { scope: 'project', items: [{ key: 'وقت البث' }] },
  ]);
  const parentProject = (await owner.get(`${projects}/${parent.id}`)).body.data;
  await owner.put(`${projects}/${parent.id}/members`).send({ version: parentProject.version, members: [] });
  const afterRevoke = (await editor.get(`/test/project-memory/${child.id}`)).body.data.sources;
  expect(afterRevoke).toHaveLength(1);
  expect(afterRevoke[0]).toMatchObject({ scope: 'project', items: [{ key: 'ضيف الحلقة' }] });
});
