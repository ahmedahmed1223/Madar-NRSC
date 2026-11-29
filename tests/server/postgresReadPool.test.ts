import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { PostgresReadPool } from '../../src/server/postgres/readPool';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { initializePostgresSchema } from '../../src/server/postgres/schema';

it('rejects unsafe schema identifiers before opening a connection', () => {
  expect(() => new PostgresReadPool('postgresql://unused', 'public; DROP SCHEMA public')).toThrow('Invalid PostgreSQL read schema');
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('performs concurrent read-only PostgreSQL searches without blocking the event loop', async () => {
  const url = process.env.POSTGRES_TEST_URL!;
  const schema = 'madar_read_' + randomBytes(6).toString('hex');
  const writer = new PostgresDatabase(url, { schema });
  initializePostgresSchema(writer);
  const reader = new PostgresReadPool(url, schema, 2);
  try {
    writer.prepare("INSERT INTO meta(key,value) VALUES (?,?)").run('read-test', 'preserved');
    let timerRan = false;
    const timer = setTimeout(() => { timerRan = true; }, 20);
    const reads = await Promise.all([1, 2].map(() => reader.read(async session => {
      await session.all('SELECT pg_sleep(0.08)');
      return session.all<{ value: string }>('SELECT value FROM meta WHERE key = ?', 'read-test');
    })));
    clearTimeout(timer);
    expect(timerRan).toBe(true);
    expect(reads).toEqual([[{ value: 'preserved' }], [{ value: 'preserved' }]]);
    await expect(reader.read(session => session.all("DELETE FROM meta WHERE key = 'read-test'"))).rejects.toThrow();
    expect(writer.prepare('SELECT value FROM meta WHERE key = ?').get('read-test')).toEqual({ value: 'preserved' });
    expect(await reader.read(session => session.all("SELECT count(*) AS n FROM meta WHERE key = 'read-test'"))).toEqual([{ n: 1 }]);
  } finally {
    await reader.close();
    writer.exec(`DROP SCHEMA "${schema}" CASCADE`);
    writer.close();
  }
});
