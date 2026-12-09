import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { createApp } from '../../src/server/app';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { SyncService } from '../../src/server/sync';
import { createTestServer, loginAgent } from '../helpers';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL', 'MADAR_G03_OWNER_NONCE', 'MADAR_G03_CLUSTER_DIR', 'MADAR_G03_DISK_ROOT'];
it.skipIf(keys.every(key => process.env[key] === undefined))('serves only freshly authorized assigned results through the native PG19 test route', async () => {
  const { url, nonce } = fixtureOptIn(process.env)!;
  await assertOwnedCluster(url, nonce);
  vi.stubEnv('POSTGRES_TEST_URL', url);
  const { db, config, close } = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const schema = db.postgresSchema!;
  const writer = new Client({ connectionString: url });
  try {
    expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await writer.connect();
    await writer.query(`SET search_path TO "${schema}"`);
    const user = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {}, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    db.writeRow('users', user.id, { ...user.d, stationId: 'gaza', isActive: true,
      customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign'] }, user.p, null);
    const id = 'g03-native-http-task';
    const title = 'مُتَابَعَةُ اجْتِمَاعِ التَّحْرِيرِ';
    db.writeRow('tasks', id, { id, title, status: 'TODO', assigneeId: user.id, stationId: 'gaza' }, -30, null);
    await writer.query(assignedTaskSearchCandidateDDL(true));
    const attest = vi.fn(() => assertOwnedCluster(url, nonce));
    await expect(db.attestNativeTaskLauncherFixture({ isTest: false, isProduction: false }, url, attest)).rejects.toThrow('owned test fixture');
    await expect(db.attestNativeTaskLauncherFixture({ isTest: true, isProduction: true }, url, attest)).rejects.toThrow('owned test fixture');
    expect(attest).not.toHaveBeenCalled();
    const nativeTaskLauncherFixture = await db.attestNativeTaskLauncherFixture(config, url, attest);
    const app = createApp(db, config, { nativeTaskLauncherFixture }).app;
    const agent = await loginAgent(app, user.d.email);
    const query = 'متابعة اجتماع التحرير';
    const scope = { userId: user.id, dbId: db.dbId };
    const search = (term = query) => agent.post('/api/v1/data/task-launcher-search').set('X-NRCS-Client', 'web').send({ scope, query: term });
    const legacy = vi.spyOn(SyncService.prototype, 'searchTaskLauncher');
    const read = vi.spyOn(PostgresReadPool.prototype, 'readBefore');
    const allowed = await search();
    expect(allowed.status).toBe(200);
    expect(allowed.headers['cache-control']).toBe('no-store');
    expect(allowed.body).toEqual({ success: true, scope, query, hits: [{ id, title, status: 'TODO', assignee: '' }] });
    expect(read).toHaveBeenCalledTimes(3);
    expect(legacy).not.toHaveBeenCalled();

    const noMatch = 'عبارة بلا نتيجة';
    const empty = await search(noMatch);
    expect(empty.status).toBe(200);
    expect(empty.headers['cache-control']).toBe('no-store');
    expect(empty.body).toEqual({ success: true, scope, query: noMatch, hits: [] });
    expect(read).toHaveBeenCalledTimes(6);
    expect(legacy).not.toHaveBeenCalled();

    await writer.query('DROP INDEX '+assignedTaskSearchIndexName);
    const unavailable = await search(noMatch);
    expect(unavailable.status).toBe(503);
    expect(unavailable.headers['cache-control']).toBe('no-store');
    expect(unavailable.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
    expect(read).toHaveBeenCalledTimes(7);
    await writer.query(assignedTaskSearchCandidateDDL(true));

    const native = PostgresReadPool.prototype.readBefore;
    read.mockRestore();
    const realRead = PostgresReadPool.prototype.readBefore;
    let physicalDrain: Promise<void> | undefined;
    const timedRead = vi.spyOn(PostgresReadPool.prototype, 'readBefore').mockImplementation(
      function (this: PostgresReadPool, operation, deadlineAt) {
        const work = realRead.call(this, async session => {
          await session.all('SELECT pg_sleep(2)');
          return operation(session);
        }, deadlineAt);
        physicalDrain = work.drained;
        return work;
      } as typeof native);
    const timedOut = await search(noMatch);
    expect(timedOut.status).toBe(503);
    expect(timedOut.headers['cache-control']).toBe('no-store');
    expect(timedOut.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
    expect(timedRead).toHaveBeenCalledTimes(1);
    expect(physicalDrain).toBeDefined();
    await physicalDrain;
    await new Promise<void>(resolve => setImmediate(resolve));
    timedRead.mockRestore();

    const changeDuringProof = (after: number, mutate: (count: number) => void) => {
      const deadlines: number[] = [];
      const spy = vi.spyOn(PostgresReadPool.prototype, 'readBefore').mockImplementation(
        function (this: PostgresReadPool, operation, deadlineAt) {
          deadlines.push(deadlineAt);
          const count = deadlines.length;
          const outcome = realRead.call(this, operation, deadlineAt);
          return count === after || (after === -1 && (count === 2 || count === 5))
            ? { ...outcome, drained: outcome.drained.then(() => { mutate(count); }) } : outcome;
        } as typeof native);
      return { spy, deadlines };
    };
    const independentWrite = (count: number) => {
      const other = 'independent-proof-' + count;
      db.writeRow('tasks', other, { id: other, stationId: 'beirut', assigneeId: 'different-fixture-owner',
        title, status: 'TODO' }, 0, null);
    };
    const assertUnavailable = (response: Awaited<ReturnType<typeof search>>) => {
      expect(response.status).toBe(503);
      expect(response.headers['cache-control']).toBe('no-store');
      expect(response.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
    };
    const advanced = changeDuringProof(2, independentWrite);
    const recovered = await search();
    expect(recovered.status).toBe(200);
    expect(recovered.body.hits).toEqual(allowed.body.hits);
    expect(advanced.deadlines).toHaveLength(6);
    expect(new Set(advanced.deadlines).size).toBe(1);
    advanced.spy.mockRestore();

    const churn = changeDuringProof(-1, independentWrite);
    assertUnavailable(await search());
    expect(churn.deadlines).toHaveLength(6);
    expect(new Set(churn.deadlines).size).toBe(1);
    churn.spy.mockRestore();

    const originalTask = db.getRow('tasks', id)!;
    const removeAssignment = () => db.writeRow('tasks', id, { ...originalTask.d, assigneeId: 'different-fixture-owner' }, originalTask.p, null);
    const restoreAssignment = () => db.writeRow('tasks', id, originalTask.d, originalTask.p, null);
    const changedBetweenScans = changeDuringProof(1, removeAssignment);
    assertUnavailable(await search());
    expect(changedBetweenScans.deadlines).toHaveLength(3);
    changedBetweenScans.spy.mockRestore();
    restoreAssignment();

    const changedAfterScans = changeDuringProof(2, removeAssignment);
    const nowExcluded = await search();
    expect(nowExcluded.status).toBe(200);
    expect(nowExcluded.body.hits).toEqual([]);
    expect(changedAfterScans.deadlines).toHaveLength(6);
    expect(new Set(changedAfterScans.deadlines).size).toBe(1);
    changedAfterScans.spy.mockRestore();
    restoreAssignment();

    // A second session proves that only the actual retried session is revoked.
    const sessions = () => writer.query<{ id: string }>('SELECT id FROM sessions WHERE user_id=$1', [user.id]);
    const priorSessions = new Set((await sessions()).rows.map(row => row.id));
    const retryAgent = await loginAgent(app, user.d.email);
    const newSessions = (await sessions()).rows.filter(row => !priorSessions.has(row.id));
    expect(newSessions).toHaveLength(1);
    const retriedSessionId = newSessions[0].id;
    const retrySearch = () => retryAgent.post('/api/v1/data/task-launcher-search')
      .set('X-NRCS-Client', 'web').send({ scope, query });
    expect((await retrySearch()).body.hits).toEqual(allowed.body.hits);

    const retryDeadlines: number[] = [];
    const snapshotRevisions: string[] = [];
    const revokeDuringRetry = vi.spyOn(PostgresReadPool.prototype, 'readBefore').mockImplementation(
      function (this: PostgresReadPool, operation, deadlineAt) {
        retryDeadlines.push(deadlineAt);
        const readNumber = retryDeadlines.length;
        const outcome = realRead.call(this, operation, deadlineAt);
        if (readNumber !== 2 && readNumber !== 5) return outcome;
        return { ...outcome, drained: outcome.drained.then(async () => {
          const snapshot = await outcome.result as { kind?: string; stamp?: { revision: string }; hits?: { id: string }[] };
          // Witness the same matching task in both attempts before mutating the fixture.
          expect(snapshot.kind).toBe('complete');
          expect(snapshot.hits?.map(hit => hit.id)).toEqual([id]);
          snapshotRevisions.push(snapshot.stamp!.revision);
          if (readNumber === 2) independentWrite(7);
          else {
            // This SQL commit completes before the sixth (final fresh RR) read begins.
            const removed = await writer.query('DELETE FROM sessions WHERE user_id=$1 AND id=$2', [user.id, retriedSessionId]);
            expect(removed.rowCount).toBe(1);
          }
        }) };
      } as typeof native);
    assertUnavailable(await retrySearch());
    expect(snapshotRevisions).toHaveLength(2);
    expect(snapshotRevisions[1]).not.toBe(snapshotRevisions[0]);
    expect(retryDeadlines).toHaveLength(6);
    expect(new Set(retryDeadlines).size).toBe(1);
    expect(legacy).not.toHaveBeenCalled();
    revokeDuringRetry.mockRestore();
    expect((await search()).body.hits).toEqual(allowed.body.hits);

    let attempts = 0;
    let revoked = false;
    vi.spyOn(PostgresReadPool.prototype, 'readBefore').mockImplementation(function (this: PostgresReadPool, operation, deadlineAt) {
      const outcome = realRead.call(this, operation, deadlineAt);
      if (++attempts !== 2) return outcome;
      return { ...outcome, drained: outcome.drained.then(async () => {
        const removal = await writer.query('DELETE FROM sessions WHERE user_id=$1', [user.id]);
        revoked = removal.rowCount === 1;
      }) };
    } as typeof native);
    const denied = await search(noMatch);
    expect(revoked).toBe(true);
    expect(attempts).toBe(3);
    expect(denied.status).toBe(503);
    expect(denied.headers['cache-control']).toBe('no-store');
    expect(denied.body).toEqual({ success: false, code: 'TASK_LAUNCHER_SEARCH_UNAVAILABLE' });
    expect(legacy).not.toHaveBeenCalled();
  } finally {
    vi.restoreAllMocks();
    close();
    try { if (/^madar_test_[a-f0-9]{12}$/.test(schema)) await writer.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE'); }
    finally { await writer.end(); vi.unstubAllEnvs(); }
  }
}, 15000);
