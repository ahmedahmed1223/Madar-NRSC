import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { PostgresReadPool, type AsyncReadSession } from '../../src/server/postgres/readPool';
import { createTestServer } from '../helpers';

it.skipIf(!process.env.POSTGRES_TEST_URL)('opens each search snapshot and sets its local limits together, including after rollback', async () => {
  const { db, close } = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const schema = db.postgresSchema!;
  const pool = new PostgresReadPool(process.env.POSTGRES_TEST_URL!, schema, 1, 1, { reuseSql: true, batchSetup: true });
  const query = vi.spyOn(Client.prototype, 'query');
  const inspect = (session: AsyncReadSession) => session.all(`SELECT current_schema() AS schema,
    current_setting('transaction_isolation') AS isolation, current_setting('transaction_read_only') AS readonly,
    current_setting('statement_timeout') AS timeout, current_setting('lock_timeout') AS lock_timeout,
    current_setting('TimeZone') AS timezone, pg_backend_pid() AS pid`);
  try {
    const [initial] = await pool.read(inspect);
    expect(initial).toMatchObject({
      schema, isolation: 'repeatable read', readonly: 'on', timeout: '10s', lock_timeout: '2s', timezone: 'UTC',
    });
    await expect(pool.read(session => session.all('UPDATE meta SET value = value WHERE false')))
      .rejects.toMatchObject({ code: '25006' });
    query.mockClear();
    const next = pool.readBefore(inspect, performance.now() + 2000);
    try { await expect(next.result).resolves.toEqual([initial]); }
    finally { await next.drained; }
    // One setup exchange, one inspection, one commit. No settings carried from a previous transaction.
    expect(query).toHaveBeenCalledTimes(3);
    expect(query.mock.calls[0][0]).toMatch(/^BEGIN .*READ ONLY;.*set_config/);
    expect(query.mock.calls[2][0]).toBe('COMMIT');
  } finally {
    query.mockRestore();
    await pool.close();
    close();
  }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('retains the revision during a concurrent write and observes it in the next search snapshot', async () => {
  const { db, close } = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  const pool = new PostgresReadPool(process.env.POSTGRES_TEST_URL!, db.postgresSchema!, 1, 1,
    { reuseSql: true, batchSetup: true });
  const read = (session: AsyncReadSession) => session.all("SELECT value FROM meta WHERE key = 'rev'");
  try {
    const before = db.currentRev();
    await pool.read(async session => {
      expect(await read(session)).toEqual([{ value: String(before) }]);
      const id = 'concurrent-task';
      db.writeRow('tasks', id, { id, title: 'تزامن القراءة مع الكتابة' }, 0, null);
      expect(await read(session)).toEqual([{ value: String(before) }]);
    });
    const next = pool.readBefore(read, performance.now() + 2000);
    try { await expect(next.result).resolves.toEqual([{ value: String(before + 1) }]); }
    finally { await next.drained; }
  } finally {
    await pool.close();
    close();
  }
});
