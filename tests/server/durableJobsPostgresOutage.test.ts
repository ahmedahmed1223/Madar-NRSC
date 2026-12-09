import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { backgroundJobSchema, DurableJobs } from '../../src/server/durableJobs';

it.skipIf(!process.env.MADAR_G05_PG19_BIN)('fails enqueue during an owned PostgreSQL 19 crash stop and recovers the previously committed queue effect once', async () => {
  const binaries = await realpath(process.env.MADAR_G05_PG19_BIN!);
  const execute = (name: string, ...args: string[]) => execFileSync(join(binaries, name), args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000,
  });
  expect(execute('postgres', '--version')).toMatch(/^postgres \(PostgreSQL\) 19\./u);
  const root = await mkdtemp(join(await realpath(tmpdir()), 'madar-g05-'));
  const data = join(root, 'data');
  const secretPath = join(root, 'secret');
  const secret = randomBytes(32).toString('hex');
  const owner = 'madar_g05_' + randomBytes(6).toString('hex');
  const listener = createServer();
  const port = await new Promise<number>((resolve, reject) => {
    listener.once('error', reject);
    listener.listen(0, '127.0.0.1', () => resolve((listener.address() as AddressInfo).port));
  });
  await new Promise<void>((resolve, reject) => listener.close(error => error ? reject(error) : resolve()));
  const connectionString = `postgresql://${owner}:${secret}@127.0.0.1:${port}/postgres?sslmode=disable`;
  const workspace = 'owned_g05_work_' + randomBytes(6).toString('hex');
  const queueRows = () => sql(`SELECT id, name, state, attempts_started FROM "${backgroundJobSchema(workspace)}".job ORDER BY id`);
  let started = false;
  let ownedPid: string | undefined;
  let ownerId: string | undefined;
  let producer: DurableJobs | undefined;
  let consumer: DurableJobs | undefined;
  const error = vi.fn();
  async function connect() {
    const db = new Client({ connectionString, connectionTimeoutMillis: 3000, query_timeout: 3000 });
    try { await db.connect(); return db; }
    catch (reason) { await db.end().catch(() => {}); throw reason; }
  }
  async function pidFile() {
    const [pid, path] = (await readFile(join(data, 'postmaster.pid'), 'utf8')).split('\n');
    if (!/^[1-9]\d*$/u.test(pid) || path !== data) throw Error('Owned PostgreSQL process could not be attested');
    return pid;
  }
  async function start() {
    // Only a fresh loopback port and its random SCRAM principal; never an externally configured DSN.
    execute('pg_ctl', '-D', data, '-l', join(root, 'postgres.log'), '-w', '-t', '10', 'start');
    started = true;
    ownedPid = await pidFile();
    const db = await connect();
    try {
      const { rows: [identity] } = await db.query(`SELECT current_setting('data_directory') AS path, current_user AS owner,
        current_setting('server_version_num')::int AS version, system_identifier::text AS system FROM pg_control_system()`);
      expect(identity).toMatchObject({ path: data, owner });
      expect(Math.floor(identity.version / 10_000)).toBe(19);
      if (ownerId) expect(identity.system).toBe(ownerId);
      else ownerId = identity.system;
    } finally { await db.end(); }
  }
  async function stop(mode: 'immediate' | 'fast') {
    if (!started) return;
    if (!ownedPid || ownedPid !== await pidFile()) throw Error('Refusing to stop a PostgreSQL process outside this fixture');
    execute('pg_ctl', '-D', data, '-w', '-t', '10', '-m', mode, 'stop');
    started = false;
    ownedPid = undefined;
  }
  async function sql(query: string) {
    const db = await connect();
    try { return (await db.query(query)).rows; }
    finally { await db.end(); }
  }
  try {
    await writeFile(secretPath, secret + '\n', { mode: 0o600 });
    execute('initdb', '-D', data, '-U', owner, '--pwfile=' + secretPath, '--auth=scram-sha-256', '--no-sync', '--locale=C');
    await rm(secretPath);
    // Append only to the freshly initialized cluster's own config.
    await writeFile(join(data, 'postgresql.conf'), `\nlisten_addresses = '127.0.0.1'\nport = ${port}\nunix_socket_directories = ''\nio_method = 'sync'\n`, { flag: 'a' });
    await start();
    await sql('CREATE TABLE public.g05_effect (id text PRIMARY KEY)');
    producer = new DurableJobs(connectionString, workspace, error);
    await producer.initialize();
    producer.register('before-outage', async () => { throw Error('The producer must never run work'); });
    producer.register('during-outage', async () => { throw Error('The producer must never run work'); });
    const queued = await producer.enqueue('before-outage');
    expect(queued?.id).toBeTruthy();
    expect(await sql('SELECT * FROM public.g05_effect')).toEqual([]);

    // Crash-stop only the freshly started PostgreSQL instance; no queue worker has run yet.
    await stop('immediate');
    await expect(connect()).rejects.toMatchObject({ code: 'ECONNREFUSED' });
    await expect(producer.enqueue('during-outage')).rejects.toThrow();
    await producer.close();
    producer = undefined;

    await start();
    expect(await sql('SELECT * FROM public.g05_effect')).toEqual([]);
    expect(await queueRows()).toEqual([{ id: queued?.id, name: 'before-outage', state: 'waiting', attempts_started: 0 }]);
    consumer = new DurableJobs(connectionString, workspace, error);
    await consumer.initialize();
    let oldAttempts = 0;
    let failedEnqueueAttempts = 0;
    consumer.register('before-outage', async () => {
      oldAttempts++;
      await sql("INSERT INTO public.g05_effect(id) VALUES ('before')");
    });
    consumer.register('during-outage', async () => { failedEnqueueAttempts++; });
    const stillQueued = await consumer.enqueue('before-outage');
    expect(stillQueued?.id).toBe(queued?.id);
    await consumer.start();
    await expect.poll(queueRows, { timeout: 8_000, interval: 100 })
      .toEqual([{ id: queued?.id, name: 'before-outage', state: 'completed', attempts_started: 1 }]);
    expect(await sql('SELECT id FROM public.g05_effect ORDER BY id')).toEqual([{ id: 'before' }]);
    await consumer.close();
    consumer = undefined;
    expect(oldAttempts).toBe(1);
    expect(failedEnqueueAttempts).toBe(0);
  } finally {
    await Promise.allSettled([consumer?.close(), producer?.close()]);
    await stop('fast');
    await rm(root, { recursive: true, force: true });
  }
}, 60_000);
