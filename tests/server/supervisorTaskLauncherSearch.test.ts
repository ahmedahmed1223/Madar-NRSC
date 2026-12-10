import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { compilePostgresStatement } from '../../src/server/postgres/statements';
import { supervisorTaskCohortSql, supervisorTaskPoolIndexDDL, supervisorTaskPoolIndexName } from '../../src/server/postgres/supervisorTaskQueryPlan';
import { matchesQuery } from '../../src/shared/search';
import { TASK_LAUNCHER_LIMIT, taskLauncherHit } from '../../src/shared/taskLauncherSearch';
import { currentBusinessActor } from '../../src/server/auth';
import { readDepartmentTaskLauncherSnapshot, readFreshDepartmentTaskLauncherAuthority } from '../../src/server/postgres/departmentTaskLauncherSearch';
import { releaseTaskLauncherSearch } from '../../src/server/taskLauncherReadFence';
import { canRead } from '../../src/server/policy';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/data/task-launcher-search';
const headers = { 'X-NRCS-Client': 'web' };
const term = 'مراجعة المشرف';

async function scopeFixture() {
  const instance = await createTestServer();
  const { app, db } = instance;
  const pg = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  try {
    await pg.connect();
    await pg.query('SET search_path TO "' + db.postgresSchema + '"');
    const users = db.listCollection('users');
    const [head, manager, broad, legacy, other] = [
      'journalist@akhbar.tv', 'producer@akhbar.tv', 'editor@akhbar.tv', 'reporter@akhbar.tv', 'admin@akhbar.tv',
    ].map(email => users.find(row => row.d.email === email)!);
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, {
      ...settings.d,
      stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
      departments: [
        { id: 'desk-gaza', name: 'مكتب غزة', headUserId: head.id, stationIds: ['gaza'] },
        { id: 'desk-child', name: 'مكتب المتابعة', parentId: 'desk-gaza' },
        { id: 'desk-beirut', name: 'مكتب بيروت', headUserId: manager.id, stationIds: ['beirut'] },
        { id: 'desk-elsewhere', name: 'مكتب آخر' },
      ],
      moduleAccess: { tasks: { mode: 'everyone', scopes: [
        { stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [manager.id, other.id] }] },
      ] } },
    }, settings.p, null);
    const canReadTasks = ['tasks.view', '!work.assigned_only', '!tasks.create_assign'];
    for (const [actor, patch] of [
      [head, { stationId: 'gaza', departmentId: 'desk-elsewhere' }],
      [manager, { stationId: 'beirut', departmentId: 'desk-beirut', role: 'STATION_MANAGER' }],
      [broad, { stationId: 'gaza', departmentId: 'desk-elsewhere', role: 'STATION_MANAGER' }],
      [legacy, { stationId: undefined, departmentId: undefined, department: 'مكتب المتابعة' }],
    ] as const) db.writeRow('users', actor.id, { ...actor.d, customPermissions: canReadTasks, ...patch }, actor.p, null);

    const stringify = JSON.stringify;
    const specimens = [
      ['a-own', `"assigneeId":${stringify(head.id)},"departmentId":"desk-elsewhere","stationId":"gaza"`, 1],
      ['b-inherited-alias', `"assigneeId":1e-700,"assignedToId":${stringify(legacy.id)},"assignedToName":"اسم قديم"`, 1],
      ['c-child-pool', '"assigneeId":false,"assignedToId":"","departmentId":"desk-child","deletedAt":0', 1],
      ['d-shadowed', `"assigneeId":${stringify(other.id)},"assignedToId":${stringify(legacy.id)},"departmentId":"desk-child"`, 1],
      ['e-malformed', `"assigneeId":[],"assignedToId":${stringify(legacy.id)},"departmentId":"desk-child"`, 1],
      ['f-remote-own', `"assigneeId":${stringify(head.id)},"stationId":"beirut"`, 1],
      ['g-remote-pool', '"departmentId":"desk-beirut","ownerStationId":"beirut"', 2],
      ['h-remote-member', `"assigneeId":${stringify(manager.id)},"departmentId":"desk-child"`, 2],
      ['i-soft-delete', `"assigneeId":${stringify(head.id)},"deletedAt":{}`, 2],
      ['j-tombstone', `"assigneeId":${stringify(head.id)}`, 2, 1],
      ['k-broad-local', '"departmentId":"desk-elsewhere","stationId":"gaza"', 2],
      ['l-remote-owner-scope', `"assigneeId":${stringify(legacy.id)},"ownerStationId":"beirut"`, 2],
    ] as const;
    for (const [suffix, fields, position, deleted = 0] of specimens) {
      const id = 'supervisor-' + suffix;
      const d = `{"id":"${id}","title":"مُرَاجَعَةُ الْمُشْرِف ${suffix}","status":"TODO",${fields}}`;
      await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        VALUES ('tasks',$1,$2,$3,20000,$4,'fixture','fixture')`, [id, d, position, deleted]);
    }

    const attach = async (record: typeof head) => {
      const agent = await loginAgent(app, record.d.email);
      const { rows: [session] } = await pg.query('SELECT id FROM sessions WHERE user_id=$1', [record.id]);
      return { agent, userId: record.id, sessionId: session.id as string };
    };
    const leader = await attach(head);
    const stationLeader = await attach(manager);
    const stationManager = await attach(broad);
    const oracle = (actor: typeof leader, query: string) => {
      const auth = currentBusinessActor(db, actor)!;
      return db.listCollection('tasks').flatMap(row => {
        if (!row.d || row.deleted || row.d.deletedAt ||
            !canRead(auth, row.c, row.d, (collection, id) => db.getRow(collection, id)?.d)) return [];
        const hit = taskLauncherHit(row.d);
        return hit && matchesQuery(query, hit.title, hit.assignee) ? [hit] : [];
      }).slice(0, TASK_LAUNCHER_LIMIT);
    };
    return { instance, pg, leader, stationLeader, stationManager, legacy, settings, oracle };
  } catch (error) {
    await pg.end();
    instance.close();
    throw error;
  }
}

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')(
  'matches the product read authority for department heads and broader managers in two stations', async () => {
    const fixture = await scopeFixture();
    const { instance, pg, leader, stationLeader, stationManager, oracle } = fixture;
    try {
      for (const [actor, expectedIds] of [
        [leader, ['a-own', 'b-inherited-alias', 'c-child-pool']],
        [stationLeader, ['g-remote-pool', 'h-remote-member']],
        [stationManager, ['a-own', 'b-inherited-alias', 'c-child-pool', 'd-shadowed', 'e-malformed', 'k-broad-local']],
      ] as const) {
        const search = (query: string) => actor.agent.post(endpoint).set(headers)
          .send({ query, scope: { userId: actor.userId, dbId: instance.db.dbId } }).expect(200);
        const expected = oracle(actor, term);
        expect(expected.map(row => row.id)).toEqual(expectedIds.map(suffix => 'supervisor-' + suffix));
        expect((await search(term)).body.hits).toEqual(expected);
        expect((await search('لا نتيجة للبحث')).body.hits).toEqual([]);
      }
    } finally {
      await pg.end();
      instance.close();
    }
  },
);

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')(
  'uses both attested indexes for experimental department search and returns no partial result', async () => {
    const fixture = await scopeFixture();
    const { instance, pg, leader, stationLeader, stationManager, legacy, oracle } = fixture;
    const { db, config } = instance;
    const experimental = createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
    try {
      const connect = async (actor: typeof leader) => {
        const browser = await loginAgent(experimental, db.getRow('users', actor.userId)!.d.email);
        return (query = term) => browser.post(endpoint).set(headers).send({ query, scope: { userId: actor.userId, dbId: db.dbId } });
      };
      const queryHead = await connect(leader);
      const queryStationHead = await connect(stationLeader);
      const queryBroad = await connect(stationManager);
      const expectedHead = oracle(leader, term);
      const expectedStationHead = oracle(stationLeader, term);
      const expectedBroad = oracle(stationManager, term);
      const scan = vi.spyOn(db, 'listCollection');
      for (const search of [queryHead, queryStationHead]) {
        const missing = await search().expect(503);
        expect(missing.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
      }
      await pg.query(assignedTaskSearchCandidateDDL(false));
      await pg.query('CREATE INDEX ' + supervisorTaskPoolIndexName + " ON entities(position,id) WHERE collection='tasks'");
      await queryHead().expect(503);
      await pg.query('DROP INDEX ' + supervisorTaskPoolIndexName);
      await pg.query(supervisorTaskPoolIndexDDL(false));
      await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        SELECT 'tasks', id, jsonb_build_object('id', id, 'title', 'مُرَاجَعَةُ الْمُشْرِف', 'status','TODO',
          'departmentId','desk-elsewhere','assigneeId', CASE WHEN i<5000 THEN 'outside-roster' END),
          30,25000+i,0,'fixture','fixture'
        FROM generate_series(1,10000) i CROSS JOIN LATERAL (SELECT 'supervisor-foreign-'||i AS id) named`);
      await pg.query('ANALYZE entities');
      for (const [kind, key, index] of [
        ['owner', leader.userId, assignedTaskSearchIndexName],
        ['pool', 'desk-child', supervisorTaskPoolIndexName],
      ] as const) {
        const sql = compilePostgresStatement(supervisorTaskCohortSql(kind));
        const plan = (await pg.query('EXPLAIN ' + sql.text, sql.bind([key, 256]))).rows.map(row => row['QUERY PLAN']).join('\n');
        expect(plan).toContain(index);
      }
      expect((await queryHead().expect(200)).body.hits).toEqual(expectedHead);
      expect((await queryStationHead().expect(200)).body.hits).toEqual(expectedStationHead);
      expect((await queryHead('لا نتيجة للبحث').expect(200)).body.hits).toEqual([]);
      expect(scan.mock.calls.filter(([collection]) => collection === 'tasks')).toHaveLength(0);
      // The wider station role remains on the product path even while its canonical result grows.
      expect((await queryBroad().expect(200)).body.hits.slice(0, expectedBroad.length)).toEqual(expectedBroad);
      expect(scan.mock.calls.filter(([collection]) => collection === 'tasks')).toHaveLength(1);

      const source = db.indexedTaskLauncherSource()!;
      const binding = { ...leader, databaseId: db.dbId, schema: source.schema, generation: source.generation,
        stationId: 'gaza', isCurrentGeneration: source.isCurrent };
      const capture = async () => {
        const read = source.readBefore(session => readDepartmentTaskLauncherSnapshot(session, binding, term), performance.now() + 1200);
        try { return await read.result; } finally { await read.drained; }
      };
      const beforeMove = await capture();
      expect(beforeMove).toMatchObject({ kind: 'complete', hits: expectedHead });
      const member = db.getRow('users', legacy.id)!;
      db.writeRow('users', member.id, { ...member.d, stationId: 'beirut' }, member.p, null);
      const afterMove = await capture();
      const fresh = readFreshDepartmentTaskLauncherAuthority(source, binding, performance.now() + 1200);
      const current = await fresh.result;
      await fresh.drained;
      expect(releaseTaskLauncherSearch(binding, beforeMove, afterMove, current, Date.now(), true)).toEqual({ kind: 'unavailable' });
      expect((await queryHead().expect(200)).body.hits.map((row: { id: string }) => row.id)).toEqual([
        'supervisor-a-own', 'supervisor-c-child-pool',
      ]);
      await pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        SELECT 'tasks', id,jsonb_build_object('id', id, 'departmentId','desk-child','status','TODO'),
          40,40000+i,0,'fixture','fixture'
        FROM generate_series(1,257) i CROSS JOIN LATERAL (SELECT 'supervisor-budget-'||i AS id) named`);
      const overBudget = await queryHead().expect(503);
      expect(overBudget.body).not.toHaveProperty('hits');
      expect(scan.mock.calls.filter(([collection]) => collection === 'tasks')).toHaveLength(1);
    } finally {
      await pg.end();
      instance.close();
    }
  },
);
