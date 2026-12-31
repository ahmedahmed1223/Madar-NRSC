import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName, assignedTaskSearchReplacementIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { taskSearchCohort, taskSearchMonitor } from '../../src/server/taskSearchRollout';
import { createTestServer, loginAgent } from '../helpers';

it('holds indexed search in production 10.9 even if a previously configured enrollment remains', () => {
  const env = { NODE_ENV: 'production', EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true',
    SESSION_SECRET: 'production-config-test-only-not-a-secret' };
  for (const percent of [5, 25, 100]) {
    const stale = { ...env, MADAR_TASK_SEARCH_PERCENT: String(percent) };
    expect(loadConfig(stale).taskSearchPercent).toBe(0);
    expect(loadConfig(stale)).toMatchObject({
      taskSearchConfiguredPercent: percent, taskSearchPercent: 0, taskSearchMetrics: false, experimentalAssignedTaskSearch: false,
    });
    expect(stale.MADAR_TASK_SEARCH_PERCENT).toBe(String(percent));
    expect(loadConfig({ ...stale, MADAR_TASK_SEARCH_METRICS: 'true' })).toMatchObject({ taskSearchPercent: 0, taskSearchMetrics: true });
    expect(loadConfig({ ...stale, NODE_ENV: 'test', EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'false' })).toMatchObject({
      taskSearchConfiguredPercent: percent, taskSearchPercent: percent, taskSearchMetrics: true, experimentalAssignedTaskSearch: false,
    });
  }
  expect(loadConfig(env)).toMatchObject({ taskSearchConfiguredPercent: 0, taskSearchPercent: 0, taskSearchMetrics: false, experimentalAssignedTaskSearch: false });
  for (const value of ['-1', '10.7', '101', 'all']) {
    expect(() => loadConfig({ ...env, MADAR_TASK_SEARCH_PERCENT: value })).toThrow();
  }
  const ids = Array.from({ length: 400 }, (_, i) => 'staff-' + i);
  const selected = (p: number) => ids.filter(id => taskSearchCohort(id, p));
  expect(selected(0)).toEqual([]);
  expect(selected(100)).toEqual(ids);
  expect(selected(5).length).toBeGreaterThan(0);
  expect(selected(5).length).toBeLessThan(selected(25).length);
  expect(selected(25)).toEqual(expect.arrayContaining(selected(5)));
});

it('keeps failures out of latency percentiles and separates search and save samples', () => {
  const report = vi.fn();
  const record = taskSearchMonitor(5, report);
  record('sync', 200, 21, 0);
  record('standard', 503, 1, 0);
  for (let i = 1; i <= 100; i++) record('assigned-index', 200, i, i);
  record('sync', 500, 1, 300_001);
  record('standard', 503, 1, 300_001);
  expect(report.mock.calls.map(args => args[0])).toEqual([
    { path: 'assigned-index', percent: 5, completed: 100, failed: 0, p95Ms: 95, p99Ms: 99 },
    { path: 'sync', percent: 5, completed: 1, failed: 1, p95Ms: 21, p99Ms: 21 },
    { path: 'standard', percent: 5, completed: 0, failed: 2, p95Ms: null, p99Ms: null },
  ]);
});

it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql')('admits only bounded authorized employees and rolls back without changing their results', async () => {
  const fixture = await createTestServer({ MADAR_TASK_SEARCH_PERCENT: '100' });
  const { db, app, config } = fixture;
  const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  try {
    await sql.connect();
    expect(db.postgresSchema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await sql.query('SET search_path TO "' + db.postgresSchema + '"');
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: 'gaza', name: 'Gaza', linkedIds: [] }],
      moduleAccess: {} }, settings.p, null);
    const reporter = db.listCollection('users').find(r => r.d.email === 'reporter@akhbar.tv')!;
    const user = { ...reporter.d, stationId: 'gaza', isActive: true,
      customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'] };
    db.writeRow('users', reporter.id, user, reporter.p, null);
    const agent = await loginAgent(app, user.email);
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const adminId = (await admin.get('/api/v1/auth/me')).body.user.id;
    const search = (client = agent, userId = reporter.id) => client.post('/api/v1/data/task-launcher-search')
      .set('X-NRCS-Client', 'web').send({ scope: { userId, dbId: db.dbId }, query: 'بلاغ مرحلي' });
    const write = (id: string, assigneeId: string, title = 'بلاغ مرحلي') =>
      db.writeRow('tasks', id, { id, title, stationId: 'gaza', status: 'TODO', assigneeId }, 1, null);
    write('mine', reporter.id);
    write('theirs', adminId);
    const before = await search().expect(200);
    expect(before.headers['server-timing']).toBeUndefined();
    expect(before.body.hits.map((hit: {id: string}) => hit.id)).toEqual(['mine']);
    await sql.query(assignedTaskSearchCandidateDDL(true));
    await sql.query('UPDATE sessions SET last_seen_at=$1 WHERE user_id=$2', [new Date(0).toISOString(), reporter.id]);
    const touch = vi.spyOn(db, 'touchSession');
    const after = await search().expect(200);
    expect(touch).toHaveBeenCalledTimes(1);
    expect(after.headers['server-timing']).toBe('task-index');
    expect(after.body).toEqual(before.body);
    await search(agent, adminId).expect(409);
    expect((await search(admin, adminId).expect(200)).headers['server-timing']).toBeUndefined();
    const stopped = await loginAgent(createApp(db, { ...config, taskSearchPercent: 0 }).app, user.email);
    const standard = await search(stopped).expect(200);
    expect(standard.headers['server-timing']).toBeUndefined();
    expect(standard.body).toEqual(before.body);
    db.transaction(() => {
      for (let i = 0; i < 256; i++) write('extra-' + i, reporter.id, 'مادة أخرى');
    });
    const overflow = await search().expect(200);
    expect(overflow.headers['server-timing']).toBeUndefined();
    expect(overflow.body).toEqual(before.body);
    db.writeRow('users', reporter.id, { ...user, customPermissions: ['work.assigned_only', '!tasks.view'] }, reporter.p, null);
    await search().expect(403);
  } finally {
    await sql.end();
    fixture.close();
  }
}, 60_000);


it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql').each([false, true])(
  'production holds traditional search and sync for legacy imports (existing index: %s)', async (existingIndex) => {
    const fixture = await createTestServer({ MADAR_TASK_SEARCH_PERCENT: '100', EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
    const { db, config } = fixture;
    const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
    try {
      await sql.connect();
      expect(db.postgresSchema).toMatch(/^madar_test_[a-f0-9]{12}$/);
      await sql.query('SET search_path TO "' + db.postgresSchema + '"');
      const settings = db.getRow('settings', 'singleton')!;
      db.writeRow('settings', settings.id, { ...settings.d,
        stations: [{ id: 'gaza', name: 'Gaza', linkedIds: [] }], moduleAccess: {} }, settings.p, null);
      const reporter = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
      const adminId = db.findUserIdByEmail('admin@akhbar.tv')!;
      db.writeRow('users', reporter.id, { ...reporter.d, stationId: 'gaza', isActive: true,
        customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign', '!cards.manage'] }, reporter.p, null);

      // Model imported rows where the pre-existing revision counter is lower than the imported versions.
      const beforeRevision = db.currentRev();
      const title = 'بلاغ تقليدي مؤجل';
      const imported = (id: string, assigneeId: string) => ({ id, title, assigneeId, stationId: 'gaza', status: 'TODO', priority: 'NORMAL' });
      for (const [offset, item] of [imported('held-legacy-own', reporter.id), imported('held-legacy-other', adminId)].entries()) {
        await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
          VALUES('tasks',$1,$2::jsonb,$3,$4,0,'fixture','fixture')`,
        [item.id, JSON.stringify(item), offset, beforeRevision + 10_000 + offset]);
      }
      const indexes = async () => (await sql.query('SELECT indexname FROM pg_indexes WHERE schemaname=current_schema() AND indexname IN ($1,$2) ORDER BY indexname',
        [assignedTaskSearchIndexName, assignedTaskSearchReplacementIndexName])).rows.map(row => row.indexname);
      expect(await indexes()).toEqual([]);
      if (existingIndex) await sql.query(assignedTaskSearchCandidateDDL(true));
      const originalIndexes = await indexes();
      expect(originalIndexes).toEqual(existingIndex ? [assignedTaskSearchIndexName] : []);

      // The production boundary must also reject a stale in-memory config, not merely environment parsing.
      const production = createApp(db, { ...config, isProduction: true, isTest: false,
        taskSearchPercent: 100, experimentalAssignedTaskSearch: true }).app;
      const indexedSource = vi.spyOn(db, 'indexedTaskLauncherSource');
      const indexedAuth = vi.spyOn(db, 'authenticateIndexedTaskSearch');
      const syncRows = vi.spyOn(db, 'syncAccessRows');
      const dispatch = vi.spyOn(db, 'dispatchBusiness');
      const user = await loginAgent(production, reporter.d.email);
      const admin = await loginAgent(production, 'admin@akhbar.tv');
      const search = (userId = reporter.id) => user.post('/api/v1/data/task-launcher-search')
        .set('X-NRCS-Client', 'web').send({ scope: { userId, dbId: db.dbId }, query: title });
      const before = await search().expect(200);
      expect(before.headers['server-timing']).toBeUndefined();
      expect(before.body.hits.map((hit: { id: string }) => hit.id)).toEqual(['held-legacy-own']);
      await search(adminId).expect(409);

      const saved = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: [{ c: 'tasks', op: 'upsert', id: 'held-new-own', d: imported('held-new-own', reporter.id) }] }).expect(200);
      expect(saved.body.results[0].ok).toBe(true);
      expect(db.getRow('tasks', 'held-new-own')?.d.assigneeId).toBe(reporter.id);
      expect(db.currentRev()).toBeLessThan(beforeRevision + 10_000);
      const writes = dispatch.mock.calls.map(([request]) => request).filter(request => 'command' in request && request.command.kind === 'sync');
      expect(writes).toHaveLength(1);
      expect(writes[0]).toMatchObject({ experimentalTaskSync: false });
      const after = await search().expect(200);
      expect(after.headers['server-timing']).toBeUndefined();
      expect(after.body.hits.map((hit: { id: string }) => hit.id).sort()).toEqual(['held-legacy-own', 'held-new-own']);
      expect(indexedSource).not.toHaveBeenCalled();
      expect(indexedAuth).not.toHaveBeenCalled();
      expect(syncRows).not.toHaveBeenCalled();
      expect(await indexes()).toEqual(originalIndexes);
      expect(db.getRow('tasks', 'held-legacy-other')?.d.assigneeId).toBe(adminId);
      const overview = await admin.get('/api/v1/admin/overview').expect(200);
      expect(overview.body.data.taskSearch).toEqual({ configuredPercent: 100, effectivePercent: 0, activationDeferred: true });
      db.writeRow('users', reporter.id, { ...reporter.d, customPermissions: ['work.assigned_only', '!tasks.view'] }, reporter.p, null);
      await search().expect(403);
    } finally {
      await sql.end();
      fixture.close();
      vi.restoreAllMocks();
    }
  }, 60_000);
