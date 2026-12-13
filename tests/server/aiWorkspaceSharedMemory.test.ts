import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { aiWorkspaceSharedMemoryRouter, readWorkspaceSharedMemory } from '../../src/server/aiWorkspace/sharedMemory';
import { requireAuth } from '../../src/server/auth';
import { BusinessWriteError } from '../../src/server/postgres/businessCommands';
import { createTestServer } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;
let app: express.Express;
let stationManager: ReturnType<typeof client>;
let colleague: ReturnType<typeof client>;
let admin: ReturnType<typeof client>;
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
  server.db.writeRow('settings', 'singleton', {
    ...settings.d,
    stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
    departments: [
      { id: 'newsroom', name: 'غرفة التحرير', headUserId: 'usr-4', stationIds: ['gaza'] },
      { id: 'production', name: 'الإنتاج', stationIds: ['beirut'] },
    ],
    moduleAccess: { ...settings.d.moduleAccess, aiWorkspace: { mode: 'everyone' } },
  }, settings.p, null);
  const manager = server.db.getRow('users', 'usr-4')!;
  server.db.writeRow('users', manager.id, { ...manager.d, role: 'STATION_MANAGER', stationId: 'gaza', departmentId: 'newsroom' }, manager.p, null);
  const editor = server.db.listCollection('users').find(row => row.d.email === 'presenter@akhbar.tv')!;
  server.db.writeRow('users', editor.id, { ...editor.d, role: 'PRESENTER', stationId: 'gaza', departmentId: 'newsroom' }, editor.p, null);
  app = express();
  app.use(express.json());
  const { sessionMiddleware } = await import('../../src/server/auth');
  app.use(sessionMiddleware(server.db, server.config));
  app.use('/api/v1/ai-workspace', aiWorkspaceSharedMemoryRouter(server.db));
  app.get('/test/shared-memory', requireAuth, (req, res) => res.json({ data: readWorkspaceSharedMemory(server.db, req.auth!) }));
  app.use((error: unknown, _req: express.Request, res: express.Response, next: express.NextFunction) => {
    if (error instanceof BusinessWriteError) { res.status(error.status).json({ success: false, error: error.message, code: error.code }); return; }
    next(error);
  });
  stationManager = client(await cookie('producer@akhbar.tv'));
  colleague = client(await cookie('presenter@akhbar.tv'));
  admin = client(await cookie('admin@akhbar.tv'));
});

afterAll(() => server?.close());

it('resolves institution, own station, and own department; uses scoped editor rights, version CAS, and opt-in-ready local reads', async () => {
  const initial = await stationManager.get('/api/v1/ai-workspace/shared-memory');
  expect(initial.status).toBe(200);
  expect(initial.body.data.scopes).toEqual([
    expect.objectContaining({ kind: 'institution', label: 'المؤسسة', canEdit: false }),
    expect.objectContaining({ kind: 'station', label: 'غزة', canEdit: true }),
    expect.objectContaining({ kind: 'department', label: 'غرفة التحرير', canEdit: true }),
  ]);
  expect((await colleague.get('/api/v1/ai-workspace/shared-memory')).body.data.scopes).toMatchObject([
    { kind: 'institution', canEdit: false }, { kind: 'station', canEdit: false }, { kind: 'department', canEdit: false },
  ]);
  const department = await stationManager.post('/api/v1/ai-workspace/shared-memory/department').set(headers)
    .send({ version: 0, key: 'اسم المؤسسة', text: 'مؤسسة مدار الإخبارية' });
  expect(department.status).toBe(201);
  expect((await colleague.get('/api/v1/ai-workspace/shared-memory')).body.data.scopes[2].items).toMatchObject([
    { key: 'اسم المؤسسة', text: 'مؤسسة مدار الإخبارية', enabled: true },
  ]);
  expect((await colleague.post('/api/v1/ai-workspace/shared-memory/department').set(headers).send({
    version: 1, key: 'محاولة تحرير', text: 'غير مسموح',
  })).status).toBe(403);
  expect((await stationManager.post('/api/v1/ai-workspace/shared-memory/institution').set(headers).send({
    version: 0, key: 'محاولة عامة', text: 'غير مسموح',
  })).status).toBe(403);
  const station = await stationManager.post('/api/v1/ai-workspace/shared-memory/station').set(headers)
    .send({ version: 0, key: 'نمط الأسماء', text: 'تُكتب الأسماء كاملة في أول ذكر.' });
  expect(station.status).toBe(201);
  expect((await stationManager.post('/api/v1/ai-workspace/shared-memory/station').set(headers).send({
    version: 0, key: 'تعارض', text: 'نسخة قديمة',
  })).status).toBe(409);
  const adminAdd = await admin.post('/api/v1/ai-workspace/shared-memory/institution').set(headers)
    .send({ version: 0, key: 'اسم المؤسسة', text: 'مدار' });
  expect(adminAdd.status).toBe(201);
  const runtime = await stationManager.get('/test/shared-memory');
  expect(runtime.body.data.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ scope: 'institution', key: 'اسم المؤسسة', text: 'مدار' }),
    expect.objectContaining({ scope: 'station', key: 'نمط الأسماء' }),
    expect.objectContaining({ scope: 'department', key: 'اسم المؤسسة' }),
  ]));
  expect(JSON.stringify(runtime.body)).not.toContain('تعارض');
  const item = department.body.data.items[0];
  const paused = await stationManager.patch(`/api/v1/ai-workspace/shared-memory/department/${item.id}`).set(headers)
    .send({ version: 1, enabled: false });
  expect(paused.body.data.items[0]).toMatchObject({ enabled: false });
  expect((await stationManager.get('/test/shared-memory')).body.data.items)
    .not.toEqual(expect.arrayContaining([expect.objectContaining({ scope: 'department', key: 'اسم المؤسسة' })]));
  const memoryAudits = server.db.listCollection('auditLogs').filter(row => row.d.actionType?.startsWith('AI_WORKSPACE_SHARED_MEMORY_'));
  expect(memoryAudits.length).toBeGreaterThanOrEqual(3);
  expect(memoryAudits.every(row => row.d.severity === 'INFO')).toBe(true);
});

it('drops station and department memory from the resolved scope when the actor moves', async () => {
  const user = server.db.getRow('users', 'usr-4')!;
  try {
    server.db.writeRow('users', user.id, { ...user.d, stationId: 'beirut', departmentId: 'production' }, user.p, null);
    const state = await stationManager.get('/api/v1/ai-workspace/shared-memory');
    expect(state.status).toBe(200);
    expect(state.body.data.scopes.map((scope: { kind: string; label: string }) => [scope.kind, scope.label])).toEqual([
      ['institution', 'المؤسسة'], ['station', 'بيروت'], ['department', 'الإنتاج'],
    ]);
    expect(state.body.data.scopes[1].items).toEqual([]);
    expect(state.body.data.scopes[2].items).toEqual([]);
    expect((await stationManager.get('/test/shared-memory')).body.data.items)
      .not.toEqual(expect.arrayContaining([expect.objectContaining({ scope: 'station', key: 'نمط الأسماء' })]));
  } finally {
    server.db.writeRow('users', user.id, user.d, user.p, null);
  }
});
