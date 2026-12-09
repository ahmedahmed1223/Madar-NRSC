import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL', 'MADAR_G03_OWNER_NONCE', 'MADAR_G03_CLUSTER_DIR', 'MADAR_G03_DISK_ROOT'];
const headers = { 'X-NRCS-Client': 'web' };
const endpoint = '/api/v1/data/task-launcher-search';

it.skipIf(keys.every(key => process.env[key] === undefined))('canonical PG19 launcher applies department and station scopes but decodes the full live task collection', async () => {
  const { url, nonce } = fixtureOptIn(process.env)!;
  await assertOwnedCluster(url, nonce);
  vi.stubEnv('POSTGRES_TEST_URL', url);
  const fixture = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const { app, db } = fixture;
  const pg = new Client({ connectionString: url });
  try {
    const schema = db.postgresSchema!;
    expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await pg.connect();
    const [head, member, outsider, admin] = [
      'journalist@akhbar.tv', 'reporter@akhbar.tv', 'producer@akhbar.tv', 'admin@akhbar.tv',
    ].map(email => db.listCollection('users').find(row => row.d.email === email)!);
    const stations = [{ id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] }];
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, {
      ...settings.d, stations, departments: [
        { id: 'g03-desk', name: 'غرفة الاختبار', headUserId: head.id, stationIds: ['gaza'] },
        { id: 'g03-other', name: 'قسم آخر' },
      ],
      moduleAccess: { tasks: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [admin.id] }] }] } },
    }, settings.p, null);
    for (const [actor, departmentId] of [[head, 'g03-desk'], [member, 'g03-desk'], [outsider, 'g03-other']] as const) {
      db.writeRow('users', actor.id, { ...actor.d, stationId: 'gaza', departmentId,
        customPermissions: ['tasks.view', '!work.assigned_only', '!tasks.create_assign'] }, actor.p, null);
    }
    const cases = [
      ['own', head.id, 'g03-desk', 'gaza', 'الذاتية'],
      ['team', member.id, 'g03-desk', 'gaza', 'الفريق'],
      ['pool', undefined, 'g03-desk', 'gaza', 'المتاحة'],
      ['foreign', outsider.id, 'g03-other', 'gaza', 'المحجوبة'],
      ['other-pool', undefined, 'g03-other', 'gaza', 'الخارجية'],
      ['wrong-station', member.id, 'g03-desk', 'beirut', 'البعيدة'],
    ] as const;
    cases.forEach(([name, assigneeId, departmentId, stationId, label], position) => {
      const id = 'g03-dept-' + name;
      db.writeRow('tasks', id, { id, title: 'مُرَاجَعَةُ الْبَصْمَةِ ' + label, assigneeId, departmentId,
        stationId, status: 'TODO', priority: 'NORMAL' }, position, null);
    });
    await pg.query(`INSERT INTO "${schema}".entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      SELECT 'tasks', id, jsonb_build_object('id',id,'title','مادة تجريبية','assigneeId',$1::text,'stationId','gaza','status','TODO'),
      g+100,20000+g,0,'fixture','fixture' FROM generate_series(1,1000) g
      CROSS JOIN LATERAL (SELECT 'g03-dept-padding-'||g AS id) named`, [outsider.id]);
    const supervisor = await loginAgent(app, head.d.email);
    const writer = await loginAgent(app, admin.d.email);
    const scope = { userId: head.id, dbId: db.dbId };
    const search = (query: string) => supervisor.post(endpoint).set(headers).send({ scope, query }).expect(200);
    const original = db.listCollection.bind(db);
    const liveTasks = original('tasks').length;
    let decoded = 0;
    const rows = vi.spyOn(db, 'listCollection').mockImplementation((...args) => {
      const result = original(...args);
      if (args[0] === 'tasks') decoded += result.length;
      return result;
    });
    try {
      const authorized = await search('مراجعة البصمة');
      expect(authorized.headers['cache-control']).toBe('no-store');
      expect(authorized.body.hits.map((hit: { id: string }) => hit.id)).toEqual(['own', 'team', 'pool'].map(name => 'g03-dept-' + name));
      expect(authorized.body).not.toHaveProperty('total');
      expect(authorized.text).not.toMatch(/المحجوبة|الخارجية|البعيدة/);
      expect(decoded).toBe(liveTasks);
      decoded = 0;
      expect((await search('البعيدة')).body.hits).toEqual([]);
      expect(decoded).toBe(liveTasks);
      decoded = 0;
      expect((await search('استعلاملايطابقشيئا')).body.hits).toEqual([]);
      expect(decoded).toBe(liveTasks);
      const decodedOnMiss = decoded;
      const save = async (suffix: string) => {
        const id = 'g03-dept-save-' + suffix;
        const started = performance.now();
        const response = await writer.post('/api/v1/data/sync').set(headers).send({ ops: [{ c: 'tasks', id, op: 'upsert',
          d: { id, stationId: 'gaza', title: 'حفظ اختبار منفصل', status: 'TODO', priority: 'NORMAL' } }] }).expect(200);
        const elapsed = performance.now() - started;
        expect(response.body.results[0].ok).toBe(true);
        expect(db.getRow('tasks', id)?.d.title).toBe('حفظ اختبار منفصل');
        return Math.round(elapsed);
      };
      await save('warmup');
      const baselineMs = await save('baseline');
      const [, overlappingWriteMs] = await Promise.all([search('استعلاملايطابقشيئا'), save('overlap')]);
      console.log('G03 supervisor incumbent witness', { liveTasks, decodedOnMiss, baselineMs, overlappingWriteMs });
    } finally { rows.mockRestore(); }
  } finally {
    fixture.close();
    try {
      if (/^madar_test_[a-f0-9]{12}$/.test(db.postgresSchema ?? '')) {
        await pg.query('DROP SCHEMA IF EXISTS "' + db.postgresSchema + '" CASCADE');
      }
    } finally { await pg.end(); vi.unstubAllEnvs(); }
  }
}, 45000);
