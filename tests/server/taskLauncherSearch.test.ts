import { expect, it } from 'vitest';
import { TASK_LAUNCHER_LIMIT } from '../../src/shared/taskLauncherSearch';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const endpoint = '/api/v1/data/task-launcher-search';

it('binds the actor and database and removes a reassigned task before matching or projecting', async () => {
  const server = await createTestServer();
  try {
    const { app, db } = server;
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const reporter = await loginAgent(app, 'reporter@akhbar.tv');
    const adminId = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
    const reporterId = (await reporter.get('/api/v1/auth/me').expect(200)).body.user.id;
    const scope = { userId: reporterId, dbId: db.dbId };
    const staff = { userId: adminId, dbId: db.dbId };
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess,
      tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [adminId] }] }] },
    } }, settings.p, null);
    const task = (id: string, title: string) => ({ id, title, stationId: 'gaza', assigneeId: reporterId,
      assigneeName: 'مرشح الاختبار', creatorId: adminId, status: 'TODO', priority: 'NORMAL',
      relatedEntityTitle: 'كلمةمستبعدةمنالإسقاط', description: 'نص خاص لا يعود من البحث' });
    const formerId = 'launcher-test-former';
    const retainedId = 'launcher-test-retained';
    const formerTitle = 'عنوان المهمة الأصلية آزمون';
    const retainedTitle = 'عنوان المهمة الباقية آزمون';
    const movedTitle = 'عنوان المهمة المعاد إسنادها آزمون';
    const created = db.writeRow('tasks', formerId, task(formerId, formerTitle), 1, null);
    db.writeRow('tasks', retainedId, task(retainedId, retainedTitle), 2, null);
    const search = (agent: typeof reporter, query: string, expected = scope) =>
      agent.post(endpoint).set(headers).send({ scope: expected, query });
    const initial = await search(reporter, formerTitle).expect(200);
    expect(initial.headers['cache-control']).toBe('no-store');
    expect(initial.body).toEqual({ success: true, scope, query: formerTitle,
      hits: [{ id: formerId, title: formerTitle, status: 'TODO', assignee: expect.any(String) }] });
    for (const foreign of [staff, { ...scope, dbId: 'an-independent-db' }]) {
      const denied = await search(reporter, formerTitle, foreign).expect(409);
      expect(denied.body).not.toHaveProperty('hits');
      expect(denied.text).not.toContain(formerTitle);
    }
    await search(reporter, 'س').expect(400);
    expect((await search(reporter, 'كلمةمستبعدةمنالإسقاط').expect(200)).body.hits).toEqual([]);
    db.writeRow('tasks', formerId, { ...created.d, stationId: 'beirut', title: movedTitle,
      assigneeId: adminId, assigneeName: 'اسم محمي بعد سحب الصلاحية' }, created.p, null);
    const reporterResult = await search(reporter, 'آزمون').expect(200);
    expect(reporterResult.body.hits).toEqual([{ id: retainedId, title: retainedTitle, status: 'TODO', assignee: expect.any(String) }]);
    for (const term of [formerTitle, movedTitle, 'اسم محمي بعد سحب الصلاحية']) {
      expect((await search(reporter, term).expect(200)).body.hits).toEqual([]);
    }
    const adminResult = await search(admin, movedTitle, staff).expect(200);
    expect(adminResult.body.hits).toEqual([{ id: formerId, title: movedTitle, status: 'TODO', assignee: 'اسم محمي بعد سحب الصلاحية' }]);
    const references = await reporter.post('/api/v1/data/references').set(headers)
      .send({ collection: 'tasks', ids: [formerId], scope }).expect(200);
    expect(references.body.rows).toEqual([]);
  } finally { server.close(); }
});

it('bounds authorized response rows without treating the limit as a work budget', async () => {
  const server = await createTestServer();
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const actor = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
    const query = 'عبارةسقفمشتركة';
    for (let i = 0; i < TASK_LAUNCHER_LIMIT + 5; i++) {
      const id = 'launcher-cap-' + i;
      server.db.writeRow('tasks', id, { id, title: query + i, status: 'TODO', priority: 'NORMAL',
        stationId: 'gaza', creatorId: actor, assigneeId: actor }, i, null);
    }
    const result = await admin.post(endpoint).set(headers).send({ query, scope: { userId: actor, dbId: server.db.dbId } }).expect(200);
    expect(result.body.hits).toHaveLength(TASK_LAUNCHER_LIMIT);
    expect(new Set(result.body.hits.map((row: { id: string }) => row.id)).size).toBe(TASK_LAUNCHER_LIMIT);
    expect(result.body).not.toHaveProperty('total');
  } finally { server.close(); }
});


it('searches two catalog sources without creating a shared cursor or returning a refused scope', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const actor = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
    const scope = { userId: actor, dbId: db.dbId };
    const query = 'مرجان دليل البروفة';
    db.writeRow('guests', 'catalog-hit', { id: 'catalog-hit', fullName: query }, 0, null);
    const search = (binding: typeof scope = scope) =>
      admin.post('/api/v1/data/launcher-catalog-search').set(headers).send({ scope: binding, query });
    const result = await search().expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).toMatchObject({ scope, query, sources: [
      { collection: 'episodes', rows: [], hasMore: false },
      { collection: 'guests', rows: [{ id: 'catalog-hit' }], hasMore: false },
    ] });
    const refused = await search({ ...scope, dbId: 'other-fixture' }).expect(409);
    expect(refused.body).not.toHaveProperty('sources');
    expect(refused.text).not.toContain(query);
  } finally {
    server.close();
  }
});
