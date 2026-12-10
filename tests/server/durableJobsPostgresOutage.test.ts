import { execFileSync, spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createServer, type AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { backgroundJobSchema, DurableJobs } from '../../src/server/durableJobs';

it.skipIf(!process.env.MADAR_G05_PG19_BIN)('recovers an owned PostgreSQL 19 queue after crash-stop and a receipt-backed effect after a worker loses its ACK', async () => {
  const binaries = await realpath(process.env.MADAR_G05_PG19_BIN!);
  const execute = (name: string, ...args: string[]) => execFileSync(join(binaries, name), args, {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 25_000,
  });
  // On Windows the server inherits pg_ctl's pipe handles. With piped output
  // the synchronous launcher can time out even after the server has started.
  const control = (...args: string[]) => execFileSync(join(binaries, 'pg_ctl'), args, {
    stdio: 'ignore', timeout: 25_000, windowsHide: true,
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
    if (!/^[1-9]\d*$/u.test(pid) || !path || resolve(path) !== resolve(data)) throw Error('Owned PostgreSQL process could not be attested');
    return pid;
  }
  async function start() {
    // Only a fresh loopback port and its random SCRAM principal; never an externally configured DSN.
    control('-D', data, '-l', join(root, 'postgres.log'), '-w', '-t', '10', 'start');
    started = true;
    ownedPid = await pidFile();
    const db = await connect();
    try {
      const { rows: [identity] } = await db.query(`SELECT current_setting('data_directory') AS path, current_user AS owner,
        current_setting('server_version_num')::int AS version, system_identifier::text AS system FROM pg_control_system()`);
      expect(resolve(identity.path)).toBe(resolve(data));
      expect(identity.owner).toBe(owner);
      expect(Math.floor(identity.version / 10_000)).toBe(19);
      if (ownerId) expect(identity.system).toBe(ownerId);
      else ownerId = identity.system;
    } finally { await db.end(); }
  }
  async function stop(mode: 'immediate' | 'fast') {
    if (!started) return;
    if (!ownedPid || ownedPid !== await pidFile()) throw Error('Refusing to stop a PostgreSQL process outside this fixture');
    control('-D', data, '-w', '-t', '10', '-m', mode, 'stop');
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
    // New claim, committed SQL effect, dead worker before the queue can acknowledge.
    // This receipt models an idempotent handler, not an exactly-once queue.
    await sql(`CREATE TABLE public.g05_receipt (key text PRIMARY KEY);
      CREATE TABLE public.g05_replay (worker text NOT NULL, applied boolean NOT NULL)`);
    const workerScript = `
      import { Client } from 'pg';
      import { DurableJobs } from ${JSON.stringify(fileURLToPath(new URL('../../src/server/durableJobs.ts', import.meta.url)))};
      const { G05_URL, G05_WORKSPACE, G05_ROLE } = process.env;
      const job = new DurableJobs(G05_URL, G05_WORKSPACE, () => {});
      await job.initialize();
      job.register('lost-completion-ack', async () => {
        const db = new Client({ connectionString: G05_URL, query_timeout: 3000, connectionTimeoutMillis: 3000 });
        await db.connect();
        try {
          await db.query('BEGIN');
          const receipt = await db.query("INSERT INTO public.g05_receipt VALUES ('effect-v1') ON CONFLICT DO NOTHING");
          const applied = receipt.rowCount === 1;
          if (applied) await db.query("INSERT INTO public.g05_effect VALUES ('replay-' || $1)", [G05_ROLE]);
          await db.query('INSERT INTO public.g05_replay VALUES ($1, $2)', [G05_ROLE, applied]);
          await db.query('COMMIT');
        } finally { await db.end(); }
        if (G05_ROLE === 'first') {
          process.send('committed-before-ack');
          await new Promise(() => {});
        }
      });
      if (G05_ROLE === 'first') await job.enqueue('lost-completion-ack');
      await job.start();
    `;
    const compiledWorker = await build({
      stdin: { contents: workerScript, resolveDir: process.cwd() },
      platform: 'node', format: 'esm', target: 'node22', bundle: true, packages: 'external', write: false,
    });
    function launch(role: 'first' | 'replacement') {
      return spawn(process.execPath, ['--input-type=module', '-e', compiledWorker.outputFiles[0].text], {
        env: { ...process.env, G05_URL: connectionString, G05_WORKSPACE: workspace, G05_ROLE: role },
        stdio: ['ignore', 'ignore', 'inherit', 'ipc'],
      });
    }
    async function terminate(child: ReturnType<typeof launch>) {
      if (child.exitCode !== null || child.signalCode !== null) return;
      const exited = once(child, 'exit');
      child.kill('SIGKILL');
      await exited;
    }
    const first = launch('first');
    try {
      const timer = AbortSignal.timeout(10_000);
      const message = await Promise.race([
        once(first, 'message', { signal: timer }).then(([value]) => value),
        once(first, 'exit', { signal: timer }).then(([code]) => { throw Error('Initial worker exited: ' + code); }),
      ]);
      expect(message).toBe('committed-before-ack');
      expect(await sql("SELECT worker, applied FROM public.g05_replay")).toEqual([{ worker: 'first', applied: true }]);
      const [abandoned] = (await queueRows()).filter(row => row.name === 'lost-completion-ack');
      expect(abandoned).toMatchObject({ state: 'active', attempts_started: 1 });
      await terminate(first);
      expect(first.signalCode).toBe('SIGKILL');

      const replacement = launch('replacement');
      try {
        await expect.poll(async () => (await queueRows()).filter(row => row.name === 'lost-completion-ack'), {
          timeout: 105_000, interval: 500,
        }).toEqual([{ ...abandoned, state: 'completed', attempts_started: 2 }]);
        expect(await sql("SELECT worker, applied FROM public.g05_replay ORDER BY worker")).toEqual([
          { worker: 'first', applied: true }, { worker: 'replacement', applied: false },
        ]);
        expect(await sql("SELECT id FROM public.g05_effect WHERE id LIKE 'replay-%' ORDER BY id")).toEqual([{ id: 'replay-first' }]);
      } finally { await terminate(replacement); }
    } finally { await terminate(first); }

  } finally {
    await Promise.allSettled([consumer?.close(), producer?.close()]);
    await stop('fast');
    await rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
}, 150_000);
