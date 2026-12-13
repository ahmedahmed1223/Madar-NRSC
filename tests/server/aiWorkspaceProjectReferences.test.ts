import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { aiWorkspaceProjectReferencesRouter } from '../../src/server/aiWorkspace/projectReferences';
import { aiWorkspaceProjectsRouter } from '../../src/server/aiWorkspace/projects';
import { sessionMiddleware } from '../../src/server/auth';
import { BusinessWriteError } from '../../src/server/postgres/businessCommands';
import { createTestServer } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let app: express.Express;
let owner: { get: (path: string) => request.Test; post: (path: string) => request.Test; patch: (path: string) => request.Test; delete: (path: string) => request.Test };
let outsider: { get: (path: string) => request.Test };
let projectPath: string;
const headers = { 'X-NRCS-Client': 'web' };

async function cookie(email: string) {
  const login = await request(server.app).post('/api/v1/auth/login').set(headers).send({ email, password: 'Madar@Demo2026' });
  expect(login.status).toBe(200);
  const value = login.headers['set-cookie'];
  const raw = Array.isArray(value) ? value[0] : value;
  if (!raw) throw new Error('Expected test session cookie');
  return raw.split(';')[0];
}

function client(sessionCookie: string) {
  const call = (method: 'get' | 'post' | 'patch' | 'delete', path: string) => request(app)[method](path).set('Cookie', sessionCookie);
  return { get: (path: string) => call('get', path), post: (path: string) => call('post', path),
    patch: (path: string) => call('patch', path), delete: (path: string) => call('delete', path) };
}

beforeAll(async () => {
  server = await createTestServer();
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } } }, settings.p, null);
  for (const role of server.db.listCollection('roles').filter(row => row.d.roleCode === 'PRODUCER')) {
    server.db.writeRow('roles', role.id, { ...role.d, screens: ['news', 'stories', 'tasks', 'cards', 'media'] }, role.p, null);
  }
  const ownerRow = server.db.getRow('users', 'usr-4')!;
  server.db.writeRow('users', ownerRow.id, { ...ownerRow.d, customPermissions: ['news.view', 'tasks.view', 'cards.view', 'media.view'] }, ownerRow.p, null);
  const article = { id: 'aw03-project-ref-news', title: 'خبر قابل للربط', summary: 'محتوى لا ينسخ داخل المرجع', status: 'DRAFT' };
  server.db.writeRow('news', article.id, article, 1, null);
  const story = { id: 'aw03-project-ref-story', title: 'تغطية قابلة للربط', description: 'ملخص التغطية' };
  server.db.writeRow('stories', story.id, story, 1, null);
  app = express();
  app.use(express.json());
  app.use(sessionMiddleware(server.db, server.config));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectsRouter(server.db));
  app.use('/api/v1/ai-workspace', aiWorkspaceProjectReferencesRouter(server.db));
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof BusinessWriteError) { res.status(error.status).json({ success: false, error: error.message, code: error.code }); return; }
    next(error);
  });
  owner = client(await cookie('producer@akhbar.tv'));
  outsider = client(await cookie('media@akhbar.tv'));
  const created = await owner.post('/api/v1/ai-workspace/projects').set(headers).send({
    requestId: '557c2bdb-ef18-4f9e-bbcf-a672d883b5d9', title: 'مراجع اختبار', scope: 'PERSONAL',
  });
  expect(created.status).toBe(201);
  projectPath = '/api/v1/ai-workspace/projects/' + created.body.data.id;
});

afterAll(() => server?.close());

it('searches readable local records, attaches through CAS, edits notes, and removes references', async () => {
  const candidates = await owner.get(projectPath + '/reference-candidates?q=' + encodeURIComponent('خبر قابل'));
  expect(candidates.status).toBe(200);
  expect(candidates.body.data).toContainEqual(expect.objectContaining({ collection: 'news', targetId: 'aw03-project-ref-news', title: 'خبر قابل للربط', path: '/news/aw03-project-ref-news' }));
  expect(JSON.stringify(candidates.body)).not.toContain('محتوى لا ينسخ');
  const added = await owner.post(projectPath + '/references').set(headers).send({ version: 0, collection: 'news', targetId: 'aw03-project-ref-news', note: 'راجع الخبر' });
  expect(added.status).toBe(201);
  expect(added.body.data).toMatchObject({ version: 1, items: [{ collection: 'news', title: 'خبر قابل للربط', path: '/news/aw03-project-ref-news', note: 'راجع الخبر', available: true }] });
  const id = added.body.data.items[0].id;
  expect((await owner.post(projectPath + '/references').set(headers).send({ version: 0, collection: 'stories', targetId: 'aw03-project-ref-story' })).status).toBe(409);
  const revised = await owner.patch(projectPath + '/references/' + id).set(headers).send({ version: 1, note: 'تحقق من آخر تحديث' });
  expect(revised.status).toBe(200);
  expect(revised.body.data).toMatchObject({ version: 2, items: [{ id, note: 'تحقق من آخر تحديث' }] });
  expect((await owner.delete(projectPath + '/references/' + id).set(headers).send({ version: 2 })).body.data).toEqual({ version: 3, items: [] });
});

it('rechecks project membership and target ACL, suppressing labels and paths when access is revoked', async () => {
  const added = await owner.post(projectPath + '/references').set(headers).send({ version: 3, collection: 'news', targetId: 'aw03-project-ref-news', note: '' });
  expect(added.status).toBe(201);
  const referenceId = added.body.data.items[0].id;
  expect((await outsider.get(projectPath + '/references')).status).toBe(404);
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, news: { mode: 'disabled' } } }, settings.p, null);
  try {
    const hidden = await owner.get(projectPath + '/references');
    expect(hidden.body.data.items[0]).toEqual(expect.objectContaining({ id: referenceId, available: false }));
    expect(hidden.body.data.items[0]).not.toHaveProperty('title');
    expect(hidden.body.data.items[0]).not.toHaveProperty('path');
    expect((await owner.get(projectPath + '/reference-candidates?q=' + encodeURIComponent('خبر قابل'))).body.data).toEqual([]);
    expect((await owner.patch(projectPath + '/references/' + referenceId).set(headers).send({ version: hidden.body.data.version, note: 'تعديل ممنوع' })).status).toBe(404);
    const removedHidden = await owner.delete(projectPath + '/references/' + referenceId).set(headers).send({ version: hidden.body.data.version });
    expect(removedHidden.status).toBe(200);
    expect(removedHidden.body.data.items).toEqual([]);
    const refAudits = server.db.listCollection('auditLogs').filter(row => row.d.actionType?.startsWith('AI_WORKSPACE_PROJECT_REFERENCE_'));
    expect(refAudits.length).toBeGreaterThanOrEqual(2);
    expect(refAudits.every(row => row.d.severity === 'INFO')).toBe(true);
  } finally {
    server.db.writeRow('settings', 'singleton', settings.d, settings.p, null);
  }
});
