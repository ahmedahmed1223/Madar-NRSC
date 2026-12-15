import { Client } from 'pg';
import { expect, it } from 'vitest';
import {
  assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName, assignedTaskSearchReplacementIndexName,
  readAssignedTaskSnapshot, readFreshAssignedTaskAuthority, taskLauncherIdentityStatements,
} from '../../src/server/postgres/assignedTaskSearchCandidate';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { createTestServer, loginAgent } from '../helpers';

it.skipIf(!process.env.POSTGRES_TEST_URL)('checks the current index with each actor before seeking any assigned rows', async () => {
  const url = process.env.POSTGRES_TEST_URL!;
  const { app, db, close } = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const schema = db.postgresSchema!;
  const sql = new Client({ connectionString: url });
  const pool = new PostgresReadPool(url, schema, 1, 1, { reuseSql: true, batchSetup: true, prepare: taskLauncherIdentityStatements });
  try {
    await sql.connect();
    expect(schema).toMatch(/^madar_test_[a-f0-9]{12}$/);
    await sql.query(`SET search_path TO "${schema}"`);
    const major = (await sql.query("SELECT current_setting('server_version_num')::int / 10000 AS major")).rows[0].major;
    const actor = db.listCollection('users').find(row => row.d.email === 'reporter@akhbar.tv')!;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, stations: [{ id: 'gaza', name: 'غزة' }], moduleAccess: {} }, settings.p, null);
    const principal = { ...actor.d, stationId: 'gaza', customPermissions: ['work.assigned_only', 'tasks.view', '!tasks.create_assign'] };
    db.writeRow('users', actor.id, principal, actor.p, null);
    const task = { id: 'search-admit', title: 'مُتَابَعة الطلب', status: 'TODO', assigneeId: actor.id, stationId: 'gaza' };
    db.writeRow('tasks', task.id, task, 0, null);
    await loginAgent(app, actor.d.email);
    const sessionId = (await sql.query('SELECT id FROM sessions WHERE user_id=$1', [actor.id])).rows[0].id;
    const bound = { schema, generation: db.generation, userId: actor.id, sessionId, databaseId: db.dbId,
      stationId: 'gaza', isCurrentGeneration: () => true };
    const calls: string[] = [];
    const snapshot = () => pool.read(session => {
      calls.length = 0;
      return readAssignedTaskSnapshot({
        async all<T>(statement: string, ...values: unknown[]) {
          calls.push(statement);
          return session.all<T>(statement, ...values);
        },
      }, bound, 'متابعة الطلب');
    });
    await sql.query(`CREATE INDEX ${assignedTaskSearchIndexName} ON entities (id)`);
    expect(await snapshot()).toEqual({ kind: 'unavailable' });
    expect(calls).toEqual([expect.stringContaining('pg_get_indexdef')]);
    expect(calls[0]).toContain('FROM sessions');
    await sql.query(assignedTaskSearchCandidateDDL(false, assignedTaskSearchReplacementIndexName));
    if (major !== 19) {
      expect(await snapshot()).toEqual({ kind: 'unavailable' });
      return;
    }
    expect(await snapshot()).toMatchObject({ kind: 'complete', hits: [{ id: task.id }] });
    expect(calls).toEqual([expect.stringContaining('pg_get_indexdef'), expect.stringContaining(' AS task')]);
    const plans = await pool.read(session => session.all("SELECT name FROM pg_prepared_statements WHERE name LIKE 'madar_read_%'"));
    expect(plans).toEqual([{ name: 'madar_read_1' }]);
    db.writeRow('users', actor.id, { ...principal, customPermissions: ['work.assigned_only', '!tasks.view'] }, actor.p, null);
    expect(await snapshot()).toEqual({ kind: 'unavailable' });
    expect(calls).toHaveLength(1);
    const fresh = readFreshAssignedTaskAuthority(pool, bound, performance.now() + 2000);
    try { expect(await fresh.result).toBeUndefined(); } finally { await fresh.drained; }
    db.writeRow('users', actor.id, principal, actor.p, null);
    await sql.query(`DROP INDEX ${assignedTaskSearchReplacementIndexName}`);
    expect(await snapshot()).toEqual({ kind: 'unavailable' });
    expect(calls).toHaveLength(1);
  } finally {
    await pool.close();
    await sql.end();
    close();
  }
});
