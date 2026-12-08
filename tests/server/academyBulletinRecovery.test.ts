import { createServer } from 'node:http';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';

const east = 'academy-station-east';
const west = 'academy-station-west';
const source = 'nws-1';
const bulletinId = 'academy-recovery-bulletin';
const rowId = 'academy-source-occurrence';
const postSnapshot = 'academy-after-snapshot';
const stamp = '2030-02-04T10:00:00Z';
const headers = { 'X-NRCS-Client': 'web' };
const post = (agent: request.Agent, url: string, body: object) => agent.post(url).set(headers).send(body);
const op = <T extends { id: string }>(c: string, d: T, baseV?: number) => ({ c, id: d.id, op: 'upsert', d, baseV });
async function sync(agent: request.Agent, operation: ReturnType<typeof op>) {
  return (await post(agent, '/api/v1/data/sync', { ops: [operation] }).expect(200)).body.results[0];
}

it('onboards two training desks, restores the accepted bulletin row after a lost response and rejects duplicate approval without going on air', async () => {
  const unexpectedFetch = vi.fn(() => { throw new Error('External fetch forbidden by Academy fixture'); });
  vi.stubGlobal('fetch', unexpectedFetch);
  const fixture = await createTestServer({
    DATABASE_ENGINE: 'sqlite', WIRE_POLL_MINUTES: '0', NOTIFY_DELIVERY_SECONDS: '0', STORAGE_SYNC_SECONDS: '0',
  });
  const { app, db } = fixture;
  let disposedResponse = false;
  let lostResponseArmed = false;
  const transport = createServer((req, res) => {
    if (lostResponseArmed && req.url === '/api/v1/data/sync' && req.method === 'POST') {
      lostResponseArmed = false;
      // Let the actual authenticated handler commit. Drop the socket before the first response byte.
      const originalHead = res.writeHead.bind(res);
      res.writeHead = ((...args: Parameters<typeof res.writeHead>) => {
        if (args[0] === 200 && db.getRow('bulletinStories', rowId) && !res.headersSent) {
          disposedResponse = true;
          return res.destroy();
        }
        return originalHead(...args);
      }) as typeof res.writeHead;
    }
    app(req, res);
  });
  await new Promise<void>((resolve, reject) => transport.once('error', reject).listen(0, '127.0.0.1', resolve));
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, organizationName: 'مدار | أكاديمية الاختبار',
      defaultTimezone: 'UTC', stations: [{ id: 'gaza', name: 'مركز التدريب', isMain: true },
        { id: east, name: 'الموقع الشرقي', linkedIds: [] }, { id: west, name: 'الموقع الغربي', linkedIds: [] }],
    }, settings.p, null);
    const template = db.getRow('roles', 'role-editor')!.d;
    const role = (id: string, permissions: string[]) => db.writeRow('roles', id,
      { ...template, id, roleCode: id, nameAr: id, isSystemRole: false, permissions, screens: undefined }, 100, null);
    role('academy-recovery-editor', ['tasks.view', 'news.view', 'bulletins.edit', 'bulletins.approve']);
    role('academy-recovery-observer', ['tasks.view']);

    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const temporaryPassword = 'Training@Desk-2030';
    const password = 'Renewed!Academy-2030';
    const board = async (email: string, stationId: string, customRoleId: string) => {
      await post(admin, '/api/v1/users', { user: {
        fullName: `موظف أكاديمية ${stationId}`, email, role: 'JOURNALIST', stationId, customRoleId,
      }, password: temporaryPassword }).expect(201);
      const firstLogin = await loginAgent(app, email, temporaryPassword);
      await firstLogin.get('/api/v1/data').expect(403);
      await post(firstLogin, '/api/v1/auth/change-password', { currentPassword: temporaryPassword, newPassword: password }).expect(200);
      const employee = await loginAgent(app, email, password);
      const user = (await employee.get('/api/v1/auth/me').expect(200)).body.user;
      expect(user).toMatchObject({ email, stationId, customRoleId });
      expect(db.getRow('users', user.id)?.d.id).toBe(user.id);
      return { user, employee };
    };
    const editor = await board('east-academy@example.invalid', east, 'academy-recovery-editor');
    const observer = await board('west-academy@example.invalid', west, 'academy-recovery-observer');
    const afterOnboarding = db.getRow('settings', 'singleton')!;
    const adminId = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
    // Explicit station audiences: plain tasks.view by itself is not a station-read boundary.
    db.writeRow('settings', afterOnboarding.id, { ...afterOnboarding.d, moduleAccess: {
      ...afterOnboarding.d.moduleAccess,
      tasks: { mode: 'everyone', scopes: [
        { stationId: east, mode: 'selected', audiences: [{ userIds: [adminId, editor.user.id] }] },
        { stationId: west, mode: 'selected', audiences: [{ userIds: [adminId, observer.user.id] }] },
      ] },
    } }, afterOnboarding.p, null);
    const makeTask = (id: string, stationId: string, assigneeId: string) =>
      ({ id, title: 'تكليف تدريبي داخلي', stationId, assigneeId, status: 'TODO', priority: 'MEDIUM' });
    const eastTask = makeTask('academy-task-east', east, editor.user.id);
    const westTask = makeTask('academy-task-west', west, observer.user.id);
    for (const task of [eastTask, westTask]) {
      expect(await sync(admin, op('tasks', task))).toMatchObject({ ok: true });
    }
    const checkDesk = async (agent: request.Agent, allowed: string, excluded: string) => {
      const { body } = await agent.get('/api/v1/data').expect(200);
      const ids = body.collections.tasks.map((row: { id: string }) => row.id);
      expect(ids).toContain(allowed);
      expect(ids).not.toContain(excluded);
    };
    await checkDesk(editor.employee, eastTask.id, westTask.id);
    await checkDesk(observer.employee, westTask.id, eastTask.id);

    const liveState = () => ({
      onAir: db.listCollection('onAir'), offlineAir: db.listCollection('offlineAirSessions'),
      broadcast: db.listCollection('broadcastState'),
    });
    const liveBefore = liveState();
    expect(db.getRow('news', source)?.d.status).toMatch(/^(APPROVED|PUBLISHED)$/);
    expect(await sync(admin, op('bulletins', {
      id: bulletinId, title: 'نشرة أكاديمية غير مخصصة للبث', kind: 'MAIN', date: '2030-02-04', startTime: '10:00',
      plannedSeconds: 1200, anchors: [], status: 'PLANNING', editorId: editor.user.id, createdAt: stamp, updatedAt: stamp,
    }))).toMatchObject({ ok: true });
    const story = (id: string) => ({ id, bulletinId, newsId: source, newsUpdatedAt: stamp,
      newsSourceSnapshot: 'خبر تدريبي مصطنع', rank: 1000, slug: 'خبر تدريبي', type: 'READER',
      script: 'خبر تدريبي مصطنع', status: 'DRAFT', createdAt: stamp, updatedAt: stamp });
    expect(await sync(observer.employee, op('bulletinStories', story('academy-observer-denied')))).toMatchObject({ ok: false });
    await post(observer.employee, '/api/v1/db/backups/rehearse', {}).expect(403);

    const atTransport = request.agent(transport);
    await post(atTransport, '/api/v1/auth/login', { email: editor.user.email, password }).expect(200);
    lostResponseArmed = true;
    const original = op('bulletinStories', story(rowId));
    await expect(post(atTransport, '/api/v1/data/sync', { ops: [original] }).then(response => response.status))
      .rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(disposedResponse).toBe(true);
    const committed = db.getRow('bulletinStories', rowId)!;
    expect(committed.d).toMatchObject({ status: 'DRAFT', bulletinId, newsId: source });
    const backup = await db.createBackup();
    const fileName = backup.fileName;
    const localSnapshot = join(db.backupsDir, fileName);
    const originalBackup = readFileSync(localSnapshot);
    const installation = db.dbId;
    const rehearsal = (await post(admin, '/api/v1/db/backups/rehearse', { fileName }).expect(200)).body.data;
    expect(rehearsal).toMatchObject({ compatible: true, sha256: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(await sync(admin, op('tasks', makeTask(postSnapshot, east, editor.user.id)))).toMatchObject({ ok: true });

    const restore = '/api/v1/db/backups/restore';
    await post(observer.employee, restore, { fileName, localAirEnded: true }).expect(403);
    await post(admin, restore, { fileName, localAirEnded: true }).expect(401);
    expect(db.getRow('tasks', postSnapshot)).not.toBeNull();
    const grant = (await post(admin, '/api/v1/db/confirm-operation',
      { action: 'restore', fileName, password: DEMO_PASSWORD }).expect(200)).body.data.token;
    await post(admin, restore, { fileName, confirmationToken: grant, localAirEnded: true }).expect(200);
    expect(readFileSync(localSnapshot)).toEqual(originalBackup);
    expect(db.dbId).toBe(installation);
    expect(db.getRow('tasks', postSnapshot)).toBeNull();
    expect(db.getRow('bulletinStories', rowId)).toMatchObject({ v: committed.v, d: committed.d });

    const editorAgain = await loginAgent(app, editor.user.email, password);
    const observerAgain = await loginAgent(app, observer.user.email, password);
    await checkDesk(editorAgain, eastTask.id, westTask.id);
    await checkDesk(observerAgain, westTask.id, eastTask.id);
    expect(await sync(editorAgain, original)).toMatchObject({ ok: false, code: 'CONFLICT' });
    const duplicate = 'academy-recovery-new-client-id';
    expect(await sync(editorAgain, op('bulletinStories', story(duplicate)))).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(db.getRow('bulletinStories', duplicate)).toBeNull();
    const ready = await sync(editorAgain, op('bulletinStories', { ...committed.d, status: 'READY' }, committed.v));
    expect(ready).toMatchObject({ ok: true });
    expect(await sync(editorAgain, op('bulletinStories', { ...ready.row.d, status: 'APPROVED' }, ready.row.v)))
      .toMatchObject({ ok: true });
    expect(db.listCollection('bulletinStories').filter(row => row.d.bulletinId === bulletinId)
      .map(row => [row.id, row.d.newsId, row.d.status])).toEqual([[rowId, source, 'APPROVED']]);
    expect(db.getRow('bulletins', bulletinId)?.d.status).toBe('PLANNING');
    expect(liveState()).toEqual(liveBefore);
    expect(unexpectedFetch).not.toHaveBeenCalled();
  } finally {
    await new Promise<void>(resolve => { transport.closeAllConnections(); transport.close(() => resolve()); });
    fixture.close();
    vi.unstubAllGlobals();
  }
});
