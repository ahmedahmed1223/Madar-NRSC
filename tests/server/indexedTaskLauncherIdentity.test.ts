import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { assignedTaskSearchCandidateDDL } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { hashPassword } from '../../src/server/auth';
import { createTestServer, DEMO_PASSWORD, loginAgent } from '../helpers';

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')(
  'uses the precheck database identity without a synchronous read and still refuses a foreign identity',
  async () => {
    const { config, db, close } = await createTestServer();
    const pg = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
    await pg.connect();
    try {
      await pg.query('SET search_path TO "' + db.postgresSchema + '"');
      const current = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
      db.writeRow('users', current.id, { ...current.d, stationId: 'gaza',
        customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'],
      }, current.p, null);
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }],
        moduleAccess: {},
      }, settings.p, null);
      await pg.query(assignedTaskSearchCandidateDDL(false));
      db.writeRow('tasks', 'search-identity-fixture', { id: 'search-identity-fixture', title: 'مراجعة هوية قاعدة البحث', status: 'TODO',
        stationId: 'gaza', assigneeId: current.id,
      }, 0, null);
      const experimental = createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
      const reporter = await loginAgent(experimental, current.d.email);
      const id = db.dbId;
      const readIdentity = vi.spyOn(db, 'dbId', 'get');
      const query = (dbId: string) => reporter.post('/api/v1/data/task-launcher-search').set('X-NRCS-Client', 'web')
        .send({ scope: { userId: current.id, dbId }, query: 'مراجعة هوية قاعدة البحث' });
      const result = await query(id).expect(200);
      expect(result.body.hits).toEqual([{ id: 'search-identity-fixture', title: 'مراجعة هوية قاعدة البحث', status: 'TODO', assignee: '' }]);
      expect(readIdentity).not.toHaveBeenCalled();
      const foreign = await query('unverified-other-db').expect(409);
      expect(foreign.body).not.toHaveProperty('hits');
      expect(readIdentity).toHaveBeenCalled();

      // Simulate replacement after the PostgreSQL precheck returned, but before
      // the route validates its scope. Never retain the old database identity.
      readIdentity.mockClear();
      const authenticate = db.authenticateIndexedTaskSearch.bind(db);
      vi.spyOn(db, 'authenticateIndexedTaskSearch').mockImplementationOnce(async (...args) => {
        const admitted = await authenticate(...args);
        expect(admitted?.databaseId).toBe(id);
        db.generation++;
        db.setMeta('db_id', 'replaced-during-precheck');
        return admitted;
      });
      expect((await query(id).expect(409)).body).not.toHaveProperty('hits');
      expect(readIdentity).toHaveBeenCalled();
    } finally { await pg.end(); close(); }
  },
);

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')(
  'checks the final assigned task, its lookahead and the ordered hit limit independently of page width',
  async () => {
    const { config, db, close } = await createTestServer();
    const pg = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
    try {
      await pg.connect();
      expect(db.postgresSchema).toMatch(/^madar_test_[a-f0-9]{12}$/);
      await pg.query('SET search_path TO "' + db.postgresSchema + '"');
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, { ...settings.d,
        stations: [{ id: 'gaza', name: 'غزة', linkedIds: [] }], moduleAccess: {},
      }, settings.p, null);
      const reporter = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
      const userId = 'search-page-owner';
      const email = 'search-page-owner@example.test';
      db.writeRow('users', userId, { ...reporter.d, id: userId, email, stationId: 'gaza', isActive: true,
        customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'],
      }, 0, null);
      db.setPassword(userId, email, await hashPassword(DEMO_PASSWORD), false);
      await pg.query(assignedTaskSearchCandidateDDL(false));
      const app = createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
      const agent = await loginAgent(app, email);
      const search = (query: string) => agent.post('/api/v1/data/task-launcher-search')
        .set('X-NRCS-Client', 'web').send({query, scope: { userId, dbId: db.dbId }});
      const insert = (from: number, to: number) => pg.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
        SELECT 'tasks', id, jsonb_build_object('id',id, 'title',CASE WHEN n=256 THEN 'نهاية الصفحة' ELSE 'متابعة الخبر' END,
          'status','TODO','assignedToId',$1::text,'stationId','gaza'), n,20000+n,0,'fixture','fixture'
        FROM generate_series($2::int,$3::int) n CROSS JOIN LATERAL (SELECT 'search-page-' || n AS id) names`,
      [userId, from, to]);
      await insert(1, 256);
      expect((await search('نهاية الصفحة').expect(200)).body.hits).toMatchObject([{ id: 'search-page-256' }]);
      expect((await search('بلا نتائج').expect(200)).body.hits).toEqual([]);
      await insert(257,257);
      for (const query of ['نهاية الصفحة','بلا نتائج']) {
        expect((await search(query).expect(503)).body).not.toHaveProperty('hits');
      }
      expect((await search('متابعة الخبر').expect(200)).body.hits.map((hit: {id:string}) => hit.id))
        .toEqual(Array.from({length: 100}, (_, i) => 'search-page-' + (i+1)));
    } finally { await pg.end(); close(); }
  },
);
