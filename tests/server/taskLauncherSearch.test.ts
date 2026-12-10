import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { matchesQuery } from '../../src/shared/search';
import { TASK_LAUNCHER_LIMIT, taskLauncherHit, type TaskLauncherHit } from '../../src/shared/taskLauncherSearch';
import { currentBusinessActor } from '../../src/server/auth';
import { loadConfig } from '../../src/server/config';
import { canRead } from '../../src/server/policy';
import { assignedTaskSearchCandidateDDL } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { assignedTaskLauncherCandidatesSql } from '../../src/server/postgres/taskAssignmentSql';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const endpoint = '/api/v1/data/task-launcher-search';

it('keeps PostgreSQL indexed task search opt-in in training and disabled in production', () => {
  const environment = {
    DATABASE_ENGINE: 'postgresql',
    POSTGRES_URL: 'postgresql://fixture@127.0.0.1/madar_test',
    SESSION_SECRET: 'task-search-config-fixture-do-not-use',
  };
  const indexed = (NODE_ENV: 'test' | 'production', EXPERIMENTAL_ASSIGNED_TASK_SEARCH?: string) =>
    loadConfig({ ...environment, NODE_ENV, EXPERIMENTAL_ASSIGNED_TASK_SEARCH }).experimentalAssignedTaskSearch;

  expect(indexed('test')).toBe(false);
  expect(indexed('test', 'true')).toBe(true);
  expect(indexed('production', 'true')).toBe(false);
});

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

it('reuses assignee station reads only within the current task search', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const actor = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
    const coworker = db.listCollection('users').find(row => row.d.email === 'producer@akhbar.tv')!;
    db.writeRow('users', coworker.id, { ...coworker.d, stationId: 'gaza' }, coworker.p, null);
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess,
      tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] },
    } }, settings.p, null);
    const query = 'مسار تجربة صلاحية البحث';
    const boundId = 'launcher-cached-explicit';
    db.writeRow('tasks', boundId, { id: boundId, title: query, status: 'TODO',
      assigneeId: coworker.id, stationId: 'gaza' }, 1, null);
    const inheritedIds = Array.from({ length: 8 }, (_, index) => 'launcher-cached-' + index);
    for (const id of inheritedIds) {
      db.writeRow('tasks', id, { id, title: query, status: 'TODO', assigneeId: coworker.id }, 2, null);
    }
    const search = () => admin.post(endpoint).set(headers).send({ scope: { userId: actor, dbId: db.dbId }, query }).expect(200);
    const read = vi.spyOn(db, 'getRow');
    try {
      expect((await search()).body.hits.map((hit: TaskLauncherHit) => hit.id)).toEqual([boundId, ...inheritedIds]);
      expect(read.mock.calls.filter(([collection, id]) => collection === 'users' && id === coworker.id)).toHaveLength(1);
    } finally { read.mockRestore(); }

    db.writeRow('users', coworker.id, { ...coworker.d, stationId: 'beirut' }, coworker.p, null);
    expect((await search()).body.hits.map((hit: TaskLauncherHit) => hit.id)).toEqual([boundId]);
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

it('searches an explicitly selected catalog source and checks station scope before projecting results', async () => {
  const server = await createTestServer();
  try {
    const { db, app } = server;
    const reporterRow = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    db.writeRow('users', reporterRow.id, { ...reporterRow.d, stationId: 'gaza', customPermissions: ['media.view'] }, reporterRow.p, null);
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, media: {
      mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }],
    } } }, settings.p, null);
    const reporter = await loginAgent(app, reporterRow.d.email);
    const scope = { userId: reporterRow.id, dbId: db.dbId };
    const run = (input: object) =>
      reporter.post('/api/v1/data/launcher-source-search').set(headers).send({ scope, source: 'media', query: 'احمد عفيفه', ...input });
    db.writeRow('media', 'catalog-media-gaza', { id: 'catalog-media-gaza', stationId: 'gaza', title: 'إحمد عفيفة',
      fileName: 'source-material.mov', description: 'Fixture notes', fileUrl: 'fixture-internal-file' }, 200, null);
    db.writeRow('media', 'catalog-media-other', { id: 'catalog-media-other', stationId: 'beirut', title: 'أحمد عفيفة سرّي',
      fileName: 'other-material.mov' }, 201, null);
    const result = await run({}).expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).toEqual({ success: true, scope, source: 'media', query: 'احمد عفيفه',
      hits: [{ id: 'catalog-media-gaza', title: 'إحمد عفيفة' }], incomplete: false });
    expect(result.text).not.toMatch(/fixture-internal-file|Fixture notes|other-material|سرّي/);
    await run({ source: 'users' }).expect(400);
    await run({ scope: { ...scope, dbId: 'other-database' } }).expect(409);

    const updated = db.getRow('users', reporterRow.id)!;
    db.writeRow('users', updated.id, { ...updated.d, customPermissions: ['!media.view', '!media.upload'] }, updated.p, null);
    const denied = await run({}).expect(403);
    expect(denied.text).not.toMatch(/hits|gaza|عفيفة/);
  } finally { server.close(); }
});

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')(
  'filters assigned launcher candidates in native PostgreSQL without the staged index and preserves the full collection oracle',
  async () => {
    const { app, db, close } = await createTestServer();
    const pg = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
    await pg.connect();
    try {
      await pg.query('SET search_path TO "' + db.postgresSchema + '"');
      expect((await pg.query("SELECT to_regclass('idx_g03_assigned_task_seek') AS staged")).rows[0].staged).toBeNull();
      const admin = await loginAgent(app, 'admin@akhbar.tv');
      const reporterAccount = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
      db.writeRow('users', reporterAccount.id, {
        ...reporterAccount.d, customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'],
      }, reporterAccount.p, null);
      const reporter = await loginAgent(app, 'reporter@akhbar.tv');
      const userId = (await reporter.get('/api/v1/auth/me').expect(200)).body.user.id;
      const other = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { ...settings.d.moduleAccess, tasks: {
        mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [other] }] }],
      } } }, settings.p, null);

      const query = 'متابعة نبراس';
      const own = JSON.stringify(userId);
      const peer = JSON.stringify(other);
      const boundary = 5n ** 1075n;
      const atHalf = '0.' + String(boundary).padStart(1075, '0');
      const aboveHalf = '0.' + String(boundary + 1n).padStart(1075, '0');
      const samples = [
        ['canonical', `"assigneeId":${own}`, true],
        ['legacy', `"assignedToId":${own},"assignedToName":"اسم قديم"`, true],
        ['null', `"assigneeId":null,"assignedToId":${own}`, true],
        ['blank', `"assigneeId":"","assignedToId":${own}`, true],
        ['false', `"assigneeId":false,"assignedToId":${own},"deletedAt":false`, true],
        ['zero', `"assigneeId":-0,"assignedToId":${own},"deletedAt":0`, true],
        ['underflow', `"assigneeId":-1e-700,"assignedToId":${own}`, true],
        ['half', `"assigneeId":-${atHalf},"assignedToId":${own},"deletedAt":${atHalf}`, true],
        ['above-half', `"assigneeId":${aboveHalf},"assignedToId":${own}`, false],
        ['true', `"assigneeId":true,"assignedToId":${own}`, false],
        ['array', `"assigneeId":[${own}],"assignedToId":${own}`, false],
        ['object', `"assigneeId":{},"assignedToId":${own}`, false],
        ['shadowed', `"assigneeId":${peer},"assignedToId":${own}`, false],
        ['soft-deleted', `"assigneeId":${own},"deletedAt":{}`, false],
        ['numeric-delete', `"assigneeId":${own},"deletedAt":${aboveHalf}`, false],
        ['deleted', `"assigneeId":${own}`, false],
        ['hidden-station', `"assigneeId":${own},"stationId":"beirut"`, false],
        ['other-visible-station', `"assigneeId":${own},"stationId":"istanbul"`, true],
      ] as const;
      const taskId = (label: string) => 'g03-sql-' + label;
      for (const [label, fields] of samples) {
        const id = taskId(label);
        const data = `{"id":"${id}","title":"مُتابَعَة نِبْراس ${label}","status":"TODO",${fields}}`;
        await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
          VALUES('tasks',$1,$2,30,10000,$3,'fixture','fixture')`, [id, data, label === 'deleted' ? 1 : 0]);
      }
      await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        SELECT 'tasks', id, jsonb_build_object('id',id,'assigneeId',$1::text,'title','تحضير مادة','status','TODO'),
          10,15000+i,0,'fixture','fixture'
        FROM generate_series(1,125) i CROSS JOIN LATERAL (SELECT 'g03-sql-nomatch-'||i AS id) named`, [userId]);

      const { rows: [session] } = await pg.query('SELECT id FROM sessions WHERE user_id=$1', [userId]);
      const auth = currentBusinessActor(db, { userId, sessionId: session.id })!;
      const oracle = db.listCollection('tasks').flatMap(row => {
        if (!row.d || row.deleted || row.d.deletedAt ||
            !canRead(auth, row.c, row.d, (collection, id) => db.getRow(collection, id)?.d)) return [];
        const hit = taskLauncherHit(row.d);
        return hit && matchesQuery(query, hit.title, hit.assignee) ? [hit] : [];
      }).slice(0, TASK_LAUNCHER_LIMIT);
      expect(oracle.map(row => row.id)).toEqual(samples.filter(sample => sample[2]).map(sample => taskId(sample[0])).sort());
      expect(oracle.find(row => row.id === taskId('legacy'))?.assignee).toBe('اسم قديم');

      const fullRead = vi.spyOn(db, 'listCollection');
      const lookup = (account: typeof reporter, actor: string) =>
        account.post(endpoint).set(headers).send({ query, scope: { userId: actor, dbId: db.dbId } });
      const result = await lookup(reporter, userId).expect(200);
      expect(result.body.hits).toEqual(oracle);
      expect(fullRead.mock.calls.filter(([collection]) => collection === 'tasks')).toHaveLength(0);
      const supervisory = await lookup(admin, other).expect(200);
      expect(supervisory.body.hits.map((hit: { id: string }) => hit.id)).toContain(taskId('shadowed'));
      expect(fullRead.mock.calls.filter(([collection]) => collection === 'tasks')).toHaveLength(1);

      await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        SELECT 'tasks', id, jsonb_build_object('id',id,'assigneeId',$1::text,'title','مُتابَعَة نِبْراس','status','TODO'),
          90,30000+i,0,'fixture','fixture'
        FROM generate_series(1,8000) i CROSS JOIN LATERAL (SELECT 'g03-sql-peer-'||i AS id) named`, [other]);
      const candidates = await pg.query(assignedTaskLauncherCandidatesSql, [userId]);
      expect(candidates.rows.some(row => row.id.startsWith('g03-sql-peer-'))).toBe(false);
      expect(candidates.rows.some(row => row.id === taskId('hidden-station'))).toBe(true);
      await pg.query(assignedTaskSearchCandidateDDL(false));
      await pg.query('ANALYZE entities');
      const plan = (await pg.query('EXPLAIN ' + assignedTaskLauncherCandidatesSql, [userId])).rows
        .map(row => row['QUERY PLAN']).join('\n');
      expect(plan).toContain('idx_g03_assigned_task_seek');
      expect((await lookup(reporter, userId).expect(200)).body.hits).toEqual(oracle);
    } finally {
      await pg.end();
      close();
    }
  },
);
