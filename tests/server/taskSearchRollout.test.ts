import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { loadConfig } from '../../src/server/config';
import { assignedTaskSearchCandidateDDL } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { taskSearchCohort, taskSearchMonitor } from '../../src/server/taskSearchRollout';
import { createTestServer, loginAgent } from '../helpers';

it('requires explicit enrollment in production and leaves experimental features gated', () => {
  const env = { NODE_ENV: 'production', EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true',
    SESSION_SECRET: 'production-config-test-only-not-a-secret' };
  expect(loadConfig(env)).toMatchObject({ taskSearchPercent: 0, taskSearchMetrics: false, experimentalAssignedTaskSearch: false });
  expect(loadConfig({ ...env, MADAR_TASK_SEARCH_PERCENT: '5' })).toMatchObject({
    taskSearchPercent: 5, taskSearchMetrics: true, experimentalAssignedTaskSearch: false,
  });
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
