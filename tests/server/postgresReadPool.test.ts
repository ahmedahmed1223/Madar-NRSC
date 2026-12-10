import { randomBytes } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { PostgresReadPool, type AsyncReadSession } from '../../src/server/postgres/readPool';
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

it.skipIf(!process.env.POSTGRES_TEST_URL)('rechecks read priority after a queued physical checkout', async () => {
  const reader = new PostgresReadPool(process.env.POSTGRES_TEST_URL!, 'public', 1);
  let releaseRead = () => {};
  let observeRead = () => {};
  const started = new Promise<void>(resolve => { observeRead = resolve; });
  const blocked = new Promise<void>(resolve => { releaseRead = resolve; });
  let saving = false;
  const admit = vi.fn(async () => !saving);
  const scan = vi.fn((session: AsyncReadSession) => session.all('SELECT 2 AS value'));
  try {
    const occupying = reader.read(async session => {
      observeRead();
      await blocked;
      return session.all('SELECT 1 AS value');
    });
    await started;
    const waiting = reader.read(scan, 1_000, admit);
    expect(admit).not.toHaveBeenCalled();
    saving = true;
    releaseRead();
    await expect(occupying).resolves.toEqual([{ value: 1 }]);
    await expect(waiting).rejects.toThrow();
    expect(admit).toHaveBeenCalledOnce();
    expect(scan).not.toHaveBeenCalled();
    saving = false;
    await expect(reader.read(scan, 1_000, admit)).resolves.toEqual([{ value: 2 }]);
  } finally {
    releaseRead();
    await reader.close();
  }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('warms bounded bootstrap pages and rechecks sessions after the asynchronous read', async () => {
  const { app, db, close } = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  try {
    const candidates = ['audit-task-b', 'audit-task-a', 'audit-task-removed', 'audit-task-late'];
    for (const id of candidates) {
      db.writeRow('tasks', id, { id, title: id }, id.endsWith('late') ? -1 : -2, null);
    }
    db.deleteRow('tasks', 'audit-task-removed', null);
    db.writeRow('media', 'audit-media', { id: 'audit-media' }, -2, null);

    const revision = db.currentRev();
    const pages = await db.bootstrapPageCandidates(revision, ['tasks', 'media'], 2);
    expect(pages?.filter(row => row.c === 'tasks').map(row => row.id)).toEqual(['audit-task-a', 'audit-task-b']);
    expect(pages?.find(row => row.c === 'media')?.id).toBe('audit-media');
    await expect(db.bootstrapPageCandidates(revision - 1, ['tasks'], 2)).resolves.toBeNull();

    const agent = await loginAgent(app, 'editor@akhbar.tv');
    const userId = db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!.id;
    let releaseRead!: () => void;
    const blocked = new Promise<void>(resolve => { releaseRead = resolve; });
    const readPages = db.bootstrapPageCandidates.bind(db);
    const read = vi.spyOn(db, 'bootstrapPageCandidates').mockImplementation(async (...args) => {
      await blocked;
      return readPages(...args);
    });
    const response = agent.get('/api/v1/data').then(result => result);
    try {
      await vi.waitFor(() => expect(read).toHaveBeenCalledTimes(1));
      db.deleteUserSessions(userId);
    } finally {
      releaseRead();
      await response;
      read.mockRestore();
    }
    expect((await response).status).toBe(401);

    const valid = await loginAgent(app, 'editor@akhbar.tv');
    const bootstrap = await valid.get('/api/v1/data').expect(200);
    expect(bootstrap.body).toMatchObject({ success: true, rev: db.currentRev() });
    expect(bootstrap.body.collections.tasks.some((row: { id: string }) => row.id === 'audit-task-removed')).toBe(false);
  } finally {
    close();
  }
});
