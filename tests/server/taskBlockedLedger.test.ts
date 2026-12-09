import request from 'supertest';
import path from 'node:path';
import Database from 'better-sqlite3';
import { expect, it, vi } from 'vitest';
import { loadConfig } from '../../src/server/config';
import { buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { createTestServer, loginAgent } from '../helpers';

type Server = Awaited<ReturnType<typeof createTestServer>>;
type Agent = Awaited<ReturnType<typeof loginAgent>>;
const authHeaders = { 'X-NRCS-Client': 'web' };
const url = '/api/v1/data/sync';
const flag = { EXPERIMENTAL_TASK_BLOCKED_LEDGER: 'true' };
const station = 'ledger-local';
const otherStation = 'ledger-unrelated';
const task = (id = 'task-ledger-fixture', stationId: string | null = station) => ({
  id, title: 'خاص ولا يخزن في السجل التجريبي', status: 'TODO', priority: 'NORMAL',
  ...(stationId === null ? {} : { stationId }),
});
const send = <T extends { id: string }>(agent: Agent, d: T, baseV?: number, requestId?: string) =>
  agent.post(url).set(authHeaders).send({ ops: [{ c: 'tasks', id: d.id, op: 'upsert', d, baseV, requestId }] });
const block = (d: ReturnType<typeof task>) => ({ ...d, status: 'BLOCKED', blockedReason: 'السبب لا يخزن في السجل' });
const records = (server: Server) => server.db['db'].prepare('SELECT * FROM task_blocked_ledger ORDER BY version').all();

async function fixture(server: Server) {
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, { ...settings.d,
    stations: [
      { id: station, name: 'محطة اختبار', isMain: true, linkedIds: [] },
      { id: otherStation, name: 'محطة ثانية غير مرتبطة', linkedIds: [] },
    ],
  }, settings.p, null);
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const actor = (await admin.get('/api/v1/auth/me').expect(200)).body.user.id;
  return { admin, actor };
}

it('captures only canonical committed task transitions once on authenticated sync and preserves the ledger in a logical transfer', async () => {
  const server = await createTestServer(flag);
  try {
    const { admin, actor } = await fixture(server);
    const initial = task();
    const created = (await send(admin, initial).expect(200)).body.results[0];
    expect(created).toMatchObject({ ok: true });
    expect(records(server)).toEqual([]);
    const input = { ...block(created.row.d), id: initial.id };
    const unauthenticated = request(server.app);
    await unauthenticated.post(url).set(authHeaders).send({ ops: [{ c: 'tasks', id: initial.id, op: 'upsert', d: input, baseV: created.row.v }] }).expect(401);
    const crew = server.db.listCollection('users').find(row => row.d.email === 'crew@akhbar.tv')!;
    server.db.writeRow('users', crew.id, { ...crew.d, stationId: otherStation }, crew.p, null);
    const other = await loginAgent(server.app, 'crew@akhbar.tv');
    expect((await other.get('/api/v1/auth/me').expect(200)).body.user.stationId).toBe(otherStation);
    const denied = (await send(other, input, created.row.v).expect(200)).body.results[0];
    expect(denied).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(records(server)).toEqual([]);
    const idempotencyKey = '123e4567-e89b-42d3-a456-426614174000';
    const blocked = (await send(admin, input, created.row.v, idempotencyKey).expect(200)).body.results[0];
    expect(blocked).toMatchObject({ ok: true, row: { d: { status: 'BLOCKED' } } });
    // Tasks retain their existing stale-version response on transport retries.
    expect((await send(admin, input, created.row.v, idempotencyKey).expect(200)).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect((await send(admin, input, created.row.v).expect(200)).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    const storedRevision = (server.db['db'].prepare("SELECT rev FROM entities WHERE collection = 'tasks' AND id = ?").get(initial.id) as { rev: number }).rev;
    const updated = (await send(admin, { ...input, title: 'وصف محدّث' }, blocked.row.v).expect(200)).body.results[0];
    expect(updated).toMatchObject({ ok: true });
    expect(records(server)).toEqual([{
      version: storedRevision,
      task_id: initial.id,
      task_version: blocked.row.v,
      actor_id: actor,
      station_id: station,
      occurred_at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T.*Z$/),
    }]);
    const copy = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
    try {
      expect(copy.db.importFrom(server.db)).toMatchObject({
        tables: expect.arrayContaining( [expect.objectContaining({ name: 'task_blocked_ledger', rows: 1 })]),
      });
      expect(records(copy)).toEqual(records(server));
    } finally { copy.close(); }
    const backupPath = path.join(server.dir, 'task-block-ledger-backup.sqlite');
    await server.db.writeSnapshotFile(backupPath);
    const backup = new Database(backupPath, { readonly: true, fileMustExist: true });
    try {
      expect(backup.prepare('SELECT * FROM task_blocked_ledger ORDER BY version').all()).toEqual(records(server));
    } finally { backup.close(); }
  } finally { server.close(); }
});

it('does not capture when the experiment is off and refuses opt-in in production mode', async () => {
  expect(loadConfig({ NODE_ENV: 'production', ...flag }).experimentalTaskBlockedLedger).toBe(false);
  const server = await createTestServer();
  try {
    const { admin } = await fixture(server);
    const created = (await send(admin, task()).expect(200)).body.results[0];
    expect((await send(admin, block(created.row.d), created.row.v).expect(200)).body.results[0].ok).toBe(true);
    expect(records(server)).toEqual([]);
  } finally { server.close(); }
});

it('skips existing unbound or stale station tasks, station rebinds, new blocked tasks, restores and scheduler writes', async () => {
  const server = await createTestServer(flag);
  try {
    const { admin, actor } = await fixture(server);
    for (const [id, stationId, rebound] of [
      ['unbound', null, null],
      ['stale-station', 'removed-station', 'removed-station'],
      ['rebind', null, station],
    ] as const) {
      const seed = task(id, stationId);
      const row = server.db.writeRow('tasks', id, seed, 0, null);
      const result = await send(admin, block(task(row.id, rebound)), row.v).expect(200);
      expect(result.body.results[0].ok).toBe(true);
    }
    const newBlocked = block(task('born-blocked'));
    expect((await send(admin, newBlocked).expect(200)).body.results[0].ok).toBe(true);
    const softDeletedBlocked = server.db.writeRow('tasks', newBlocked.id,
      { ...newBlocked, deletedAt: new Date().toISOString(), deletedById: actor }, 0, actor);
    await admin.post('/api/v1/trash/tasks/' + newBlocked.id + '/restore').set(authHeaders)
      .send({ baseV: softDeletedBlocked.v }).expect(200);
    const scheduled = server.db.writeRow('tasks', 'scheduler-update', task('scheduler-update'), 0, null);
    const scheduler = buildAuthContext(server.db, server.db.getRow('users', actor)!.d, 'scheduler');
    expect(new SyncService(server.db, server.dir, 0, undefined, true).apply(scheduler, [{
      c: 'tasks', op: 'upsert', id: scheduled.id, d: block(scheduled.d), baseV: scheduled.v,
    }])[0]).toMatchObject({ ok: true });
    expect(records(server)).toEqual([]);
  } finally { server.close(); }
});

it('rolls back the entity and receipt when the same transaction fails after insertion', async () => {
  const server = await createTestServer({ ...flag, DATABASE_ENGINE: 'sqlite' });
  try {
    const { admin } = await fixture(server);
    const created = (await send(admin, task()).expect(200)).body.results[0];
    const before = server.db.currentRev();
    const write = server.db.recordTaskBlockedTransition.bind(server.db);
    const loss = vi.spyOn(server.db, 'recordTaskBlockedTransition').mockImplementation((...args) => {
      write(...args);
      expect(records(server)).toHaveLength(1);
      throw new Error('isolated failure after ledger insert');
    });
    await send(admin, block(created.row.d), created.row.v).expect(500);
    expect(loss).toHaveBeenCalledOnce();
    expect(records(server)).toEqual([]);
    expect(server.db.getRow('tasks', created.row.id)).toMatchObject({ v: created.row.v, d: { status: 'TODO' } });
    expect(server.db.currentRev()).toBe(before);
    loss.mockRestore();
    await send(admin, block(created.row.d), created.row.v).expect(200);
    expect(records(server)).toHaveLength(1);
  } finally { server.close(); }
});

it('keeps at most 1,024 receipts, retaining the newest canonical database revisions', async () => {
  const server = await createTestServer({ ...flag, DATABASE_ENGINE: 'sqlite' });
  try {
    const { admin, actor } = await fixture(server);
    const created = (await send(admin, task()).expect(200)).body.results[0];
    const start = server.db.currentRev() - 1024;
    const insert = server.db['db'].prepare(`INSERT INTO task_blocked_ledger
      (version, task_id, task_version, station_id, actor_id, occurred_at) VALUES (?, ?, ?, ?, ?, ?)`);
    server.db.transaction(() => {
      for (let i = 0; i < 1024; i++) insert.run(start + i, 'old-fixture', i + 1, station, actor, '2000-01-01T00:00:00Z');
    });
    expect((await send(admin, block(created.row.d), created.row.v).expect(200)).body.results[0].ok).toBe(true);
    expect(records(server)).toHaveLength(1024);
    expect(records(server)[0]).toMatchObject({ version: start + 1 });
    expect(records(server).at(-1)).toMatchObject({ task_id: created.row.id, task_version: created.row.v + 1 });
  } finally { server.close(); }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('rolls back the entity and receipt when PostgreSQL rejects the worker transaction', async () => {
  const server = await createTestServer({ ...flag, DATABASE_ENGINE: 'postgresql' });
  try {
    const { admin } = await fixture(server);
    const created = (await send(admin, task()).expect(200)).body.results[0];
    expect(created.ok).toBe(true);
    const revision = server.db.currentRev();
    // Executed by the PostgreSQL business worker's connection, not mocked in the web process.
    const raw = server.db['db'];
    raw.exec(`
      CREATE FUNCTION test_abort_blocked_ledger() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION 'synthetic ledger transaction failure' USING ERRCODE = '23514';
      END; $$;
      CREATE TRIGGER test_abort_blocked_ledger AFTER INSERT ON task_blocked_ledger
        FOR EACH ROW EXECUTE FUNCTION test_abort_blocked_ledger();
    `);
    await send(admin, block(created.row.d), created.row.v).expect(500);
    expect(records(server)).toEqual([]);
    expect(server.db.getRow('tasks', created.row.id)).toMatchObject({ v: created.row.v, d: { status: 'TODO' } });
    expect(server.db.currentRev()).toBe(revision);
    raw.exec('DROP TRIGGER test_abort_blocked_ledger ON task_blocked_ledger; DROP FUNCTION test_abort_blocked_ledger();');
    await send(admin, block(created.row.d), created.row.v).expect(200);
    expect(records(server)).toHaveLength(1);
  } finally { server.close(); }
}, 25_000);
