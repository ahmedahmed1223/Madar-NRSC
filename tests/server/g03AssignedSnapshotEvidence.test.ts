import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import * as candidate from '../../src/server/postgres/assignedTaskSearchCandidate';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { releaseTaskLauncherSearch } from '../../src/server/taskLauncherReadFence';
import { createTestServer, loginAgent } from '../helpers';
import { assertOwnedCluster, fixtureOptIn } from './g03DomainGuard';

const keys = ['MADAR_G03_DOMAIN_URL', 'MADAR_G03_OWNER_NONCE', 'MADAR_G03_CLUSTER_DIR', 'MADAR_G03_DISK_ROOT'];

it.skipIf(keys.every(key => process.env[key] === undefined))('binds assigned-task rows and exact actor evidence inside the same PG19 read snapshot', async () => {
  const { url, nonce } = fixtureOptIn(process.env)!;
  await assertOwnedCluster(url, nonce);
  vi.stubEnv('POSTGRES_TEST_URL', url);
  const { app, db, close } = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const schema = db.postgresSchema!;
  const writer = new Client({ connectionString: url });
  const reader = new PostgresReadPool(url, schema, 1);
  try {
    expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await writer.connect();
    await writer.query(`SET search_path TO "${schema}"`);
    const user = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: {}, stations: [
      { id: 'gaza', name: 'غزة', linkedIds: [] }, { id: 'beirut', name: 'بيروت', linkedIds: [] },
    ] }, settings.p, null);
    db.writeRow('users', user.id, { ...user.d, stationId: 'gaza',
      customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign'] }, user.p, null);
    const id = 'g03-stamped-task';
    const title = 'مُتَابَعَةُ الاجْتِمَاعِ';
    db.writeRow('tasks', id, { id, title, status: 'TODO', assigneeId: user.id, stationId: 'gaza' }, -30, null);
    await loginAgent(app, user.d.email);
    const { id: sessionId, expires_at } = (await writer.query<{ id: string; expires_at: string }>(
      'SELECT id,expires_at FROM sessions WHERE user_id=$1', [user.id])).rows[0];
    const generation = db.generation;
    const bound = { schema, generation, userId: user.id, sessionId, databaseId: db.dbId, stationId: 'gaza',
      isCurrentGeneration: () => db.generation === generation };
    const exactRevision = '9007199254740993';
    await writer.query("UPDATE meta SET value=$1 WHERE key='rev'", [exactRevision]);
    await writer.query(candidate.assignedTaskSearchCandidateDDL(true));
    const read = (binding = bound) => reader.read(session => candidate.readAssignedTaskSnapshot(session, binding, 'متابعة الاجتماع'), 1000);
    const first = await read();
    // Commit an external actor + task change between the candidate's principal read
    // and first task statement. Both stamp and task text must remain from that RR snapshot.
    let movedDuringSnapshot = false;
    const second = await reader.read(session => candidate.readAssignedTaskSnapshot({
      checkpoint: session.checkpoint,
      async all<T>(sql: string, ...args: unknown[]): Promise<T[]> {
        if (!movedDuringSnapshot && sql.includes(' AS task')) {
          const updated = await writer.query(`UPDATE entities SET data=CASE
            WHEN collection='users' THEN jsonb_set(data::jsonb,'{stationId}',to_jsonb('beirut'::text))
            ELSE jsonb_set(data::jsonb,'{title}',to_jsonb('عنوان مختلف'::text)) END
            WHERE (collection='users' AND id=$1) OR (collection='tasks' AND id=$2)`, [user.id,id]);
          expect(updated.rowCount).toBe(2);
          movedDuringSnapshot = true;
        }
        return session.all<T>(sql, ...args);
      },
    }, bound, 'متابعة الاجتماع'),1000);
    expect(movedDuringSnapshot).toBe(true);
    const projected = { id, title, assignee: '', status: 'TODO' };
    expect(first).toEqual({
      kind: 'complete', hits: [projected], stamp: {
        schema, generation, userId: user.id, sessionId, databaseId: bound.databaseId, stationId: 'gaza',
        revision: exactRevision, expiresAtMs: Date.parse(expires_at),
        active: true, credentialPresent: true, mustChangePassword: false,
      },
    });
    expect(second).toEqual(first);
    if (first.kind !== 'complete' || second.kind !== 'complete') throw Error('Expected native snapshot evidence');
    expect(releaseTaskLauncherSearch(bound, first, second, second.stamp, Date.now(), true)).toEqual({kind:'complete',hits:[projected]});
    expect(await read({ ...bound, schema: 'wrong_schema' })).toEqual({kind:'unavailable'});
    expect(await read({ ...bound, sessionId: 'wrong-session' })).toEqual({kind:'unavailable'});

    expect(await read()).toEqual({kind:'unavailable'});
    const moved = await read({ ...bound, stationId: 'beirut' });
    expect(moved).toMatchObject({kind:'complete',hits:[],stamp:{revision:exactRevision,stationId:'beirut'}});
    if(moved.kind !== 'complete') throw Error('Expected new authority evidence');
    expect(releaseTaskLauncherSearch(bound, first, second, moved.stamp, Date.now(), true)).toEqual({kind:'unavailable'});

    const nextRevision = '9007199254740994';
    const fresh = async (binding = bound) => {
      const read = candidate.readFreshAssignedTaskAuthority(reader, binding, performance.now() + 1000);
      // Keep the shared pool slot until physical checkout/cleanup has settled.
      try { return await read.result; } finally { await read.drained; }
    };
    // Same-revision station drift alone invalidates the original binding.
    expect(await fresh()).toBeUndefined();
    expect(await fresh({ ...bound, stationId: 'beirut' })).toMatchObject({ revision: exactRevision, stationId: 'beirut' });
    await writer.query('BEGIN');
    await writer.query(`UPDATE entities SET data=CASE
      WHEN collection='users' THEN jsonb_set(data::jsonb,'{stationId}',to_jsonb('gaza'::text))
      ELSE data::jsonb - 'assigneeId' END
      WHERE (collection='users' AND id=$1) OR (collection='tasks' AND id=$2)`, [user.id,id]);
    await writer.query("UPDATE meta SET value=$1 WHERE key='rev'", [nextRevision]);
    await writer.query('COMMIT');
    await writer.query('DROP INDEX '+candidate.assignedTaskSearchIndexName);
    await writer.query('BEGIN');
    try {
      // Fresh authorization is non-locking even while the original revision
      // row is held by a writer: no rev FOR UPDATE, no search/index required.
      await writer.query("SELECT value FROM meta WHERE key='rev' FOR UPDATE");
      const now = await fresh();
      expect(now).toMatchObject({ revision: nextRevision, stationId: 'gaza' });
      expect(releaseTaskLauncherSearch(bound, first, second, now, Date.now(), true)).toEqual({kind:'unavailable'});
    } finally { await writer.query('ROLLBACK'); }
    await writer.query("DELETE FROM meta WHERE key='rev'");
    expect(await fresh()).toBeUndefined();
    await writer.query("INSERT INTO meta(key,value) VALUES ('rev',$1)", [nextRevision]);
    await writer.query("UPDATE sessions SET expires_at='zz-invalid' WHERE id=$1", [sessionId]);
    expect(await fresh()).toBeUndefined();
    await writer.query('UPDATE sessions SET expires_at=$2 WHERE id=$1', [sessionId, expires_at]);
    await writer.query('DELETE FROM user_credentials WHERE user_id=$1', [user.id]);
    expect(await fresh()).toBeUndefined();
  } finally {
    await reader.close();
    close();
    try { if (/^madar_test_[a-f0-9]{12}$/.test(schema)) await writer.query('DROP SCHEMA IF EXISTS "'+schema+'" CASCADE'); }
    finally { await writer.end(); vi.unstubAllEnvs(); }
  }
}, 15000);
