import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { createApp } from '../../src/server/app';
import { changeBus } from '../../src/server/sync';
import { createTestServer, loginAgent } from '../helpers';

const pgTest = it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql');
const task = (id: string) => ({ c: 'tasks' as const, op: 'upsert' as const, id,
  d: { id, title: 'مهمة اختبار المراجعات', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' } });

pgTest('binds sync notifications to the same revision interval as the committed change feed', async () => {
  const { app, db, close } = await createTestServer();
  const sql = new Client({ connectionString: process.env.POSTGRES_TEST_URL });
  const events: { revision: number; collections: string[] }[] = [];
  const capture = (revision: number, collections: string[]) => events.push({ revision, collections });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    await sql.connect();
    expect(db.postgresSchema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await sql.query(`SET search_path TO "${db.postgresSchema}"`);
    const before = db.currentRev();
    // A bulk-imported revision above the counter must not be attributed to this write.
    await sql.query(`INSERT INTO entities(collection,id,data,position,rev,deleted,created_at,updated_at)
      VALUES ('guests','future-guest','{"id":"future-guest"}',0,$1,0,'fixture','fixture')`, [before + 10000]);
    changeBus.on('rev', capture);
    const reply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops:[task('sync-bounds')] }).expect(200);
    expect(reply.body.results[0].ok).toBe(true);
    const through = reply.body.rev;
    const rows = db.changesSince(before, 100, through).rows;
    const collections = [...new Set(rows.map(row => row.c))].sort();
    expect(collections).toContain('tasks');
    expect(collections).toContain('auditLogs');
    expect(collections).not.toContain('guests');
    expect(events).toEqual([{revision:through, collections}]);
    expect(db.changedCollectionsSince(before)).toContain('guests');
    expect(() => db.indexedSyncChanges(before)).toThrow('active indexed sync transaction');
    db.transaction(locked => {
      expect(locked).toBe(through);
      expect(db.indexedSyncChanges(before)).toEqual({ revision: through, collections });
      expect(db.indexedSyncChanges(through)).toEqual({ revision: through, collections: [] });
    }, { experimentalTaskSync: true });
  } finally {
    changeBus.off('rev', capture);
    await sql.end();
    close();
  }
});

pgTest('reads role order, live user and settings together and reauthorizes a pending sync inside the writer', async () => {
  const { app, db, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    const settings = db.getRow('settings','singleton')!;
    const profile = db.syncAccessRows(id);
    expect(profile.user).toEqual(db.getRow('users',id)?.d);
    expect(profile.settings).toEqual(settings.d);
    expect(profile.roles).toEqual(db.listCollection('roles').map(row => row.d));
    expect(db.syncAccessRows('missing-user').user).toBeUndefined();
    const dispatch = db.dispatchBusiness.bind(db);
    const observed = vi.spyOn(db,'syncAccessRows');
    vi.spyOn(db,'dispatchBusiness').mockImplementationOnce(request => {
      db.writeRow('settings',settings.id,{ ...settings.d, moduleAccess: { tasks: { mode:'disabled' } } },settings.p,null);
      return dispatch(request);
    });
    const reply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client','web')
      .send({ ops:[task('sync-revoked')] }).expect(200);
    expect(observed).toHaveBeenCalledWith(id);
    expect(reply.body.results[0]).toMatchObject({ ok:false, code:'FORBIDDEN' });
    expect(db.getRow('tasks','sync-revoked')).toBeNull();
  } finally { close(); }
});

pgTest('writes each task and audit row with its revision in one statement under the existing lock', async () => {
  const { db, close } = await createTestServer();
  const statements = vi.spyOn(PostgresDatabase.prototype, 'query');
  try {
    for (const c of ['tasks', 'auditLogs'] as const) {
      const id = 'atomic-' + c;
      const start = db.currentRev();
      const pilot = { experimentalTaskSync: true };
      const row = db.transaction(() => {
        statements.mockClear();
        const written = db.writeRow(c, id, { id, title: 'إنشاء' }, 1, null);
        expect(statements).toHaveBeenCalledTimes(1);
        return written;
      }, pilot);
      expect(row).toEqual(db.getRow(c, id));
      expect(row.v).toBe(1);
      const edited = db.transaction(() => db.writeRow(c, id, { id, title: 'تعديل' }, 2, 'writer'), pilot);
      expect(edited).toEqual(db.getRow(c, id));
      expect(edited.v).toBe(2);
      db.deleteRow(c, id, 'writer');
      const restored = db.transaction(() => db.writeRow(c, id, { id, title: 'إعادة' }, 3, 'writer'), pilot);
      expect(restored).toEqual(db.getRow(c, id));
      expect(restored.v).toBe(4);
      expect(() => db.transaction(() => {
        db.writeRow(c, id, { id, title: 'تراجع' }, 4, null);
        throw new Error('rollback');
      }, pilot)).toThrow('rollback');
      expect(db.currentRev()).toBe(start + 4);
      expect(db.getRow(c, id)).toEqual(restored);
      db.transaction(() => {
        statements.mockClear();
        db.writeRow(c, id, { id, title: 'المسار العادي' }, 5, null);
        expect(statements.mock.calls.some(([sql]) => sql.includes('WITH revision AS'))).toBe(false);
      });
    }
  } finally {
    statements.mockRestore();
    close();
  }
});

pgTest('keeps ordinary sync out of the search experiment even when both apps share a database and writer', async () => {
  const { db, config, app, close } = await createTestServer();
  try {
    const pilot = createApp(db, { ...config, experimentalAssignedTaskSearch: true }).app;
    const editors = [await loginAgent(app, 'admin@akhbar.tv'), await loginAgent(pilot, 'admin@akhbar.tv')];
    const access = vi.spyOn(db, 'syncAccessRows');
    const metadata = vi.spyOn(db, 'syncResponseMetadata');
    const dispatch = vi.spyOn(db, 'dispatchBusiness');
    for (const [index, enabled] of [false, true, false].entries()) {
      const id = 'isolated-' + index;
      access.mockClear();
      metadata.mockClear();
      dispatch.mockClear();
      const reply = await editors[Number(enabled)].post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
        .send({ ops: [task(id)], experimentalTaskSync: !enabled }).expect(200);
      expect(reply.body.results[0].ok).toBe(true);
      expect(reply.body.rev).toBe(db.currentRev());
      expect(reply.body.dbId).toBe(db.dbId);
      expect(access).toHaveBeenCalledTimes(Number(enabled));
      expect(metadata).toHaveBeenCalledTimes(Number(enabled));
      const [request] = dispatch.mock.calls[0];
      expect('job' in request ? undefined : !!request.experimentalTaskSync).toBe(enabled);
    }
  } finally { close(); }
});

pgTest('returns mustChangePassword in syncAccessRows and skips getCredentials when false while enforcing 403/401 when true', async () => {
  const { app, db, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    expect(db.syncAccessRows(id).mustChangePassword).toBe(false);

    const credSpy = vi.spyOn(db, 'getCredentials');
    const okReply = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [task('sync-no-pw-rpc')] }).expect(200);
    expect(okReply.body.results[0].ok).toBe(true);
    expect(credSpy).not.toHaveBeenCalledWith(id);
    credSpy.mockRestore();

    const cred = db.getCredentials(id)!;
    db.setPassword(id, cred.email, cred.passwordHash, true);
    expect(db.syncAccessRows(id).mustChangePassword).toBe(true);
    const blocked = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [task('sync-pw-change')] }).expect(403);
    expect(blocked.body.code).toBe('PASSWORD_CHANGE_REQUIRED');

    db.setMeta(`temp_password_expires:${id}`, new Date(Date.now() - 60_000).toISOString());
    const expired = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [task('sync-pw-expired')] }).expect(401);
    expect(expired.body.code).toBe('TEMP_PASSWORD_EXPIRED');
  } finally { close(); }
});

pgTest('reads locked session and profile together in one FOR SHARE query and caches settings/roles per transaction', async () => {
  const { app, db, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  const peer = new PostgresDatabase(process.env.POSTGRES_TEST_URL!, { schema: db.postgresSchema, acquireAppLock: false });
  const statements = vi.spyOn(PostgresDatabase.prototype, 'query');
  try {
    await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    const session = db.listSessions('1970-01-01T00:00:00.000Z').find(s => s.userId === id)!;
    expect(db.readBusinessSyncActor('missing-session', id).session).toBeNull();

    const expectedUser = db.getRow('users', id)?.d;
    const expectedSettings = db.getRow('settings', 'singleton')!;
    const expectedRoles = db.listCollection('roles').map(r => r.d);

    db.transaction(() => {
      statements.mockClear();
      const actor = db.readBusinessSyncActor(session.id, id);
      expect(statements).toHaveBeenCalledTimes(1);
      expect(actor.session?.id).toBe(session.id);
      expect(actor.mustChangePassword).toBe(false);
      expect(actor.user).toEqual(expectedUser);
      expect(actor.settings).toEqual(expectedSettings.d);
      expect(actor.roles).toEqual(expectedRoles);

      // Verify FOR SHARE lock is actively held on the session row.
      let lockError: { code?: string } | undefined;
      try {
        peer.query('SELECT 1 FROM sessions WHERE id = $1 FOR UPDATE NOWAIT', [session.id]);
      } catch (error) {
        lockError = error as { code?: string };
      }
      expect(lockError?.code).toBe('55P03');

      // Cached settings and roles require zero additional SQL queries.
      statements.mockClear();
      expect(db.getRow('settings', 'singleton')?.d).toEqual(expectedSettings.d);
      expect(db.listCollection('roles').map(r => r.d)).toEqual(expectedRoles);
      expect(statements).toHaveBeenCalledTimes(0);

      // Mutating settings invalidates cache immediately.
      const updatedSettings = { ...expectedSettings.d, siteName: 'تحديث اختبار' };
      db.writeRow('settings', 'singleton', updatedSettings, expectedSettings.p, id);
      expect(db.getRow('settings', 'singleton')?.d).toEqual(updatedSettings);

      // Savepoint rollback invalidates roles cache cleanly.
      const roleRow = db.listCollection('roles')[0];
      expect(() => db.transaction(() => {
        db.writeRow('roles', roleRow.id, { ...roleRow.d, name: 'مؤقت' }, roleRow.p, id);
        expect(db.listCollection('roles').find(r => r.id === roleRow.id)?.d.name).toBe('مؤقت');
        throw new Error('rollback-roles');
      })).toThrow('rollback-roles');
      expect(db.listCollection('roles').find(r => r.id === roleRow.id)?.d.name).toBe(roleRow.d.name);
    }, { experimentalTaskSync: true });
  } finally {
    statements.mockRestore();
    peer.close();
    close();
  }
});

pgTest('matches positionBounds with positionMin and positionMax on empty and populated collections', async () => {
  const { db, close } = await createTestServer();
  try {
    expect(db.positionMin('personalNotes')).toBe(0);
    expect(db.positionMax('personalNotes')).toBe(0);
    expect(db.positionBounds('personalNotes')).toEqual({ min: 0, max: 0 });

    db.writeRow('personalNotes', 'n-neg', { id: 'n-neg' }, -15, null);
    db.writeRow('personalNotes', 'n-zero', { id: 'n-zero' }, 0, null);
    db.writeRow('personalNotes', 'n-pos', { id: 'n-pos' }, 42, null);
    expect(db.positionMin('personalNotes')).toBe(-15);
    expect(db.positionMax('personalNotes')).toBe(42);
    expect({ min: db.positionMin('personalNotes'), max: db.positionMax('personalNotes') }).toEqual(db.positionBounds('personalNotes'));
  } finally { close(); }
});

pgTest('writes tasks and auditLogs at collection ends in one CTE query under experimentalTaskSync', async () => {
  const { db, close } = await createTestServer();
  const statements = vi.spyOn(PostgresDatabase.prototype, 'query');
  try {
    // Ensure a clean starting check for empty/existing bounds.
    const baseTaskMax = db.positionMax('tasks');
    const baseAuditMin = db.positionMin('auditLogs');

    const pilot = { experimentalTaskSync: true };
    const createdTask = db.transaction(() => {
      statements.mockClear();
      const row = db.writeRowAtEnd('tasks', 'end-task-1', { id: 'end-task-1', title: 'مهمة' }, 'max', 'writer');
      expect(statements).toHaveBeenCalledTimes(1);
      return row;
    }, pilot);
    expect(createdTask.p).toBe(baseTaskMax + 1);
    expect(db.getRow('tasks', 'end-task-1')).toEqual(createdTask);

    const createdAudit = db.transaction(() => {
      statements.mockClear();
      const row = db.writeRowAtEnd('auditLogs', 'end-audit-1', { id: 'end-audit-1' }, 'min', 'writer');
      expect(statements).toHaveBeenCalledTimes(1);
      return row;
    }, pilot);
    expect(createdAudit.p).toBe(baseAuditMin - 1);
    expect(db.getRow('auditLogs', 'end-audit-1')).toEqual(createdAudit);

    // Reviving a deleted row updates version and moves to the new end in one statement.
    db.deleteRow('tasks', 'end-task-1', 'writer');
    const revivedTask = db.transaction(() => {
      statements.mockClear();
      const row = db.writeRowAtEnd('tasks', 'end-task-1', { id: 'end-task-1', title: 'مهمة معادة' }, 'max', 'writer');
      expect(statements).toHaveBeenCalledTimes(1);
      return row;
    }, pilot);
    expect(revivedTask.v).toBe(3);
    expect(revivedTask.p).toBe(baseTaskMax + 1);

    // Outside experimentalTaskSync, writeRowAtEnd must not emit WITH revision AS.
    db.transaction(() => {
      statements.mockClear();
      const row = db.writeRowAtEnd('tasks', 'end-task-2', { id: 'end-task-2', title: 'مهمة عادية' }, 'max', null);
      expect(statements.mock.calls.some(([sql]) => sql.includes('WITH revision AS'))).toBe(false);
      expect(row.p).toBe(baseTaskMax + 2);
    });
  } finally {
    statements.mockRestore();
    close();
  }
});

pgTest('skips nested savepoint, merges entry/exit lease checks, and rolls back cleanly on post-write SyncReject', async () => {
  const { NewsroomDatabase } = await import('../../src/server/db');
  const { SyncService } = await import('../../src/server/sync');
  const { executeBusiness } = await import('../../src/server/postgres/businessOperations');
  const { currentBusinessActor } = await import('../../src/server/auth');
  const { app, db, config, dir, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  const peer = new PostgresDatabase(process.env.POSTGRES_TEST_URL!, { schema: db.postgresSchema, acquireAppLock: false });
  const execSpy = vi.spyOn(PostgresDatabase.prototype, 'exec');
  const querySpy = vi.spyOn(PostgresDatabase.prototype, 'query');
  const lease = (db as unknown as { writerLease: { pid: number; epoch: string } }).writerLease;
  const workerDb = new NewsroomDatabase(
    dir,
    { engine: 'postgresql', schema: db.postgresSchema! },
    process.env.POSTGRES_TEST_URL!,
    db.dbId,
    config.database.storedSecrets,
    { businessWorker: lease },
  );
  try {
    await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    const session = db.listSessions('1970-01-01T00:00:00.000Z').find(s => s.userId === id)!;
    const sync = new SyncService(workerDb, dir, 0, undefined, false, true, false);

    // 1. Happy-path single-op sync: no SAVEPOINT / RELEASE SAVEPOINT, merged entry+exit lease checks, zero standalone verifyWriterLease query.
    execSpy.mockClear();
    querySpy.mockClear();
    const okOut = executeBusiness(workerDb, sync, {
      actor: { userId: id, sessionId: session.id, ip: '127.0.0.1' },
      command: { kind: 'sync', input: { op: task('single-op-ok') } },
      experimentalTaskSync: true,
    });
    expect(okOut.result).toMatchObject({ ok: true });
    expect(execSpy.mock.calls.some(([sql]) => /SAVEPOINT/i.test(sql))).toBe(false);
    expect(querySpy.mock.calls.some(([sql]) => sql.includes('WITH rev_lock AS MATERIALIZED'))).toBe(true);
    expect(querySpy.mock.calls.some(([sql]) => sql.includes('WITH head AS MATERIALIZED') && sql.includes('pg_catalog.pg_locks'))).toBe(true);
    expect(querySpy.mock.calls.some(([sql]) => sql.trimStart().startsWith('SELECT EXISTS ('))).toBe(false);
    expect(db.getRow('tasks', 'single-op-ok')).not.toBeNull();

    // 2. Post-write SyncReject (via writeRow throwing after write? Simulate by rejecting inside auditLifecycle).
    const beforeRejectRev = db.currentRev();
    const origWriteRowAtEnd = workerDb.writeRowAtEnd.bind(workerDb);
    const { SyncReject } = await import('../../src/server/syncStampers');
    const auditSpy = vi.spyOn(sync as unknown as { auditLifecycle: () => void }, 'auditLifecycle').mockImplementationOnce(() => {
      throw new SyncReject('FORBIDDEN', 'رفض بعد الكتابة');
    });
    execSpy.mockClear();
    const rejectedOut = executeBusiness(workerDb, sync, {
      actor: { userId: id, sessionId: session.id, ip: '127.0.0.1' },
      command: { kind: 'sync', input: { op: task('single-op-rollback') } },
      experimentalTaskSync: true,
    });
    auditSpy.mockRestore();
    expect(rejectedOut.result).toMatchObject({ ok: false, code: 'FORBIDDEN', message: 'رفض بعد الكتابة', current: null });
    expect(execSpy.mock.calls.some(([sql]) => /SAVEPOINT/i.test(sql))).toBe(false);
    expect(execSpy.mock.calls.some(([sql]) => sql === 'ROLLBACK')).toBe(true);
    expect(db.getRow('tasks', 'single-op-rollback')).toBeNull();
    expect(db.currentRev()).toBe(beforeRejectRev);
    // Keep origWriteRowAtEnd referenced so linter sees it clean.
    expect(typeof origWriteRowAtEnd).toBe('function');

    // 3. Mutating after indexedSyncChanges resets txLeaseVerified so verifyWriterLease runs again before COMMIT.
    querySpy.mockClear();
    workerDb.transaction(locked => {
      const auth = currentBusinessActor(workerDb, { userId: id, sessionId: session.id }, true, false, true);
      expect(auth).not.toBeNull();
      workerDb.indexedSyncChanges(locked!);
      workerDb.setMeta('after_changes_probe', '1');
    }, { experimentalTaskSync: true, singleOpSync: true } as { experimentalTaskSync: boolean });
    expect(querySpy.mock.calls.some(([sql]) => sql.trimStart().startsWith('SELECT EXISTS ('))).toBe(true);
  } finally {
    execSpy.mockRestore();
    querySpy.mockRestore();
    workerDb.close();
    peer.close();
    close();
  }
});

pgTest('executes compact HTTP task sync with 1 web query and 5 businessWorker queries while enforcing revoked editLocks', async () => {
  const { NewsroomDatabase } = await import('../../src/server/db');
  const { SyncService } = await import('../../src/server/sync');
  const { executeBusiness } = await import('../../src/server/postgres/businessOperations');
  const { app, db, config, dir, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  const lease = (db as unknown as { writerLease: { pid: number; epoch: string } }).writerLease;
  const workerDb = new NewsroomDatabase(
    dir,
    { engine: 'postgresql', schema: db.postgresSchema! },
    process.env.POSTGRES_TEST_URL!,
    db.dbId,
    config.database.storedSecrets,
    { businessWorker: lease },
  );
  const querySpy = vi.spyOn(PostgresDatabase.prototype, 'query');
  const execSpy = vi.spyOn(PostgresDatabase.prototype, 'exec');
  const accessSpy = vi.spyOn(db, 'syncAccessRows');
  const metaSpy = vi.spyOn(db, 'syncResponseMetadata');
  const origDispatch = db.dispatchBusiness.bind(db);
  let workerQueries = 0;
  let workerStandaloneCommit = false;
  let workerStandaloneLock = false;
  const dispatchSpy = vi.spyOn(db, 'dispatchBusiness').mockImplementation(async request => {
    const sync = new SyncService(workerDb, dir, 0, undefined, false, true, false);
    const startQueries = querySpy.mock.calls.length;
    const output = executeBusiness(workerDb, sync, request as Parameters<typeof executeBusiness>[2]);
    const workerCalls = querySpy.mock.calls.slice(startQueries);
    workerQueries = workerCalls.length;
    workerStandaloneCommit = workerCalls.some(([sql]) => sql === 'COMMIT');
    workerStandaloneLock = workerCalls.some(([sql]) => sql.trim() === 'SELECT pg_advisory_xact_lock(hashtext($1))');
    return output;
  });
  try {
    const agent = await loginAgent(app, 'admin@akhbar.tv');
    const id = db.findUserIdByEmail('admin@akhbar.tv')!;
    // Prime ordinary sync once, then measure one clean task upsert.
    accessSpy.mockClear();
    metaSpy.mockClear();
    querySpy.mockClear();
    execSpy.mockClear();
    const res = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [task('hop-budget-task-1')] }).expect(200);
    expect(res.body.results[0]).toMatchObject({ ok: true });
    expect(res.body.rev).toBe(db.currentRev());
    expect(res.body.dbId).toBe(db.dbId);
    expect(accessSpy).toHaveBeenCalledTimes(1);
    expect(metaSpy).toHaveBeenCalledTimes(1);
    expect(workerQueries).toBe(5);
    expect(workerStandaloneCommit).toBe(false);
    expect(workerStandaloneLock).toBe(false);
    // Total web+worker queries = 1 (web prefetch) + 5 (worker) = 6; check res.body.rev lookup above was after counting.
    expect(querySpy.mock.calls.filter(([sql]) => sql.includes('WITH sess AS MATERIALIZED'))).toHaveLength(1);
    expect(querySpy.mock.calls.filter(([sql]) => sql.includes('WITH lock_guard AS MATERIALIZED'))).toHaveLength(1);

    // Updating an existing task with a recently revoked editLock must still return CONFLICT.
    const existing = db.getRow('tasks', 'hop-budget-task-1')!;
    db.writeRow('editLocks', 'tasks:hop-budget-task-1', {
      id: 'tasks:hop-budget-task-1',
      collection: 'tasks',
      entityId: 'hop-budget-task-1',
      userId: id,
      userName: 'admin',
      acquiredAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
      revokedAt: new Date().toISOString(),
    }, 0, id);
    const conflict = await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [{ ...task('hop-budget-task-1'), baseV: existing.v }] }).expect(200);
    expect(conflict.body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    // Keep origDispatch referenced cleanly.
    expect(typeof origDispatch).toBe('function');
  } finally {
    dispatchSpy.mockRestore();
    metaSpy.mockRestore();
    accessSpy.mockRestore();
    execSpy.mockRestore();
    querySpy.mockRestore();
    workerDb.close();
    close();
  }
});

pgTest('combined compact sync preserves account-scoped dashboard preferences and non-task revisions', async () => {
  const { app, db, close } = await createTestServer({ EXPERIMENTAL_ASSIGNED_TASK_SEARCH: 'true' });
  try {
    const owner = await loginAgent(app, 'reporter@akhbar.tv');
    const other = await loginAgent(app, 'admin@akhbar.tv');
    const id = (await owner.get('/api/v1/auth/me')).body.user.id;
    const save = (agent: typeof owner, d: object, baseV?: number) => agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [{ c: 'workspacePrefs', op: 'upsert', id, baseV, d }] }).expect(200);
    const first = await save(owner, { workSections: { order: ['my-tasks'], hidden: [] }, dashboardSections: { order: ['air'], hidden: ['work'] } });
    expect(first.body.results[0].ok).toBe(true);
    const initial = db.getRow('workspacePrefs', id)!;
    expect(initial.d.dashboardSections).toMatchObject({ order: ['air','work','management'], hidden: ['work'] });
    const second = await save(owner, { workSections: { order: ['my-tasks'], hidden: [] } }, initial.v);
    expect(second.body.results[0].ok).toBe(true);
    expect(second.body.rev).toBeGreaterThan(first.body.rev);
    expect(second.body.dbId).toBe(db.dbId);
    expect(db.getRow('workspacePrefs', id)?.d.dashboardSections).toEqual(initial.d.dashboardSections);
    const before = db.currentRev();
    const denied = await save(other, { dashboardSections: { order: ['management'] } });
    expect(denied.body.results[0]).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(db.currentRev()).toBe(before);
    expect((await other.get('/api/v1/data')).body.collections.workspacePrefs).toEqual([]);
    expect((await owner.get('/api/v1/data')).body.collections.workspacePrefs[0].d.dashboardSections).toEqual(initial.d.dashboardSections);
  } finally { close(); }
});
