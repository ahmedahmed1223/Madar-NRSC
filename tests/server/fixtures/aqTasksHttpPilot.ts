import { once } from 'node:events';
import { realpathSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';
import express from 'express';
import { AqPhase1Error } from '../../../src/server/aqTasksPhase1';
import type { receiveAqBatch } from '../../../src/server/aqTasksReceipts';
import { createAqTasksRouter } from '../../../src/server/aqTasksRouter';

type Ingest = Parameters<typeof receiveAqBatch>[0];
type Receipt = ReturnType<typeof receiveAqBatch>;
export type PilotOptions = {
  dir: string; engine: 'sqlite' | 'postgresql'; schema: string; now: number;
  connections: { keyId: string; connectionId: string; origin: string; publicKey: string; employeeId: 'fixture-a' | 'fixture-b' }[];
  failReceiptOnce?: boolean; dropFirstReply?: boolean;
};
export type PilotInput =
  { kind: 'ingest'; input: Ingest } |
  { kind: 'inspect'; connections: string[]; batchId: string; itemId: string };
type StoredReceipt = { batchId: string; accepted: number; duplicate: number; rejected: { index: number; code: string }[] };
type Inspect = { itemEmployees: (string | null)[]; receipts: (StoredReceipt | null)[] };

export function pilotPostgresUrl(): string {
  const service = process.env.POSTGRES_TEST_URL;
  if (!service) throw new Error('AQ native pilot requires POSTGRES_TEST_URL for a disposable loopback service');
  const pg = new URL(service);
  if (!['postgres:', 'postgresql:'].includes(pg.protocol) ||
    !['127.0.0.1', 'localhost', '[::1]'].includes(pg.hostname))
    throw new Error('AQ pilot accepts only a loopback PostgreSQL test service');
  return pg.href;
}

/** Test-only loopback application. No production startup path imports it. */
export async function startAqHttpPilot(options: PilotOptions) {
  if (process.env.NODE_ENV !== 'test' || !/^qa_aq_pilot_[a-f0-9]{12}$/.test(options.schema))
    throw new Error('AQ pilot requires an isolated test workspace');
  const dir = realpathSync(options.dir);
  if (dirname(dir) !== realpathSync(tmpdir()) || !/^madar-aq-http-pilot-[a-zA-Z0-9]{6}$/.test(basename(dir)))
    throw new Error('AQ pilot requires a disposable data directory');
  const pg = options.engine === 'postgresql' ? pilotPostgresUrl() : undefined;
  const script = buildSync({
    entryPoints: [fileURLToPath(new URL('./aqTasksHttpPilotWorker.ts', import.meta.url))],
    bundle: true, write: false, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'silent',
  }).outputFiles[0].text;
  const worker = new Worker(script, { eval: true, workerData: { ...options, dir, postgresUrl: pg } });
  let serial = 0;
  let closed = false;
  const pending = new Map<number, { resolve: (value: unknown) => void; reject: (error: Error) => void }>();
  const stopped = once(worker, 'exit');
  void stopped.catch(() => {});
  const clear = () => {
    closed = true;
    for (const waiter of pending.values()) waiter.reject(new Error('AQ pilot worker unavailable'));
    pending.clear();
  };
  worker.on('error', clear);
  worker.on('exit', clear);
  try {
    const first = await Promise.race([once(worker, 'message').then(([value]) => value), stopped.then(() => null)]);
    if (first?.ready !== true) throw new Error('AQ pilot worker could not start');
  } catch (error) { await worker.terminate(); throw error; }
  worker.on('message', ({ serial: id, value, code }) => {
    const waiter = pending.get(id);
    if (!waiter) return;
    pending.delete(id);
    if (code === 'invalid_request' || code === 'body_too_large' || code === 'unauthorized' || code === 'invalid_batch')
      waiter.reject(new AqPhase1Error(code));
    else if (code) waiter.reject(Object.assign(new Error('AQ pilot operation failed'), { code }));
    else waiter.resolve(value);
  });
  function call(input: PilotInput) {
    if (closed || pending.size >= 4) return Promise.reject(new Error('AQ pilot worker unavailable or busy'));
    return new Promise<unknown>((resolve, reject) => {
      const id = ++serial;
      pending.set(id, { resolve, reject });
      try { worker.postMessage({ serial: id, ...input }); }
      catch (error) { pending.delete(id); reject(error); }
    });
  }
  const app = express();
  if (options.dropFirstReply) {
    let dropped = false;
    app.use((req, res, next) => {
      const json = res.json.bind(res);
      res.json = body => {
        if (!dropped && res.statusCode === 200 && body?.batchId) {
          dropped = true;
          req.socket.destroy();
          return res;
        }
        return json(body);
      };
      next();
    });
  }
  app.use(createAqTasksRouter({
    enabled: () => !closed,
    ingest: async input => {
      if (input.body.length > 256 * 1024) throw new AqPhase1Error('body_too_large');
      return await call({ kind: 'ingest', input }) as Receipt;
    },
  }));
  const server = app.listen(0, '127.0.0.1');
  server.maxConnections = 8;
  server.headersTimeout = 5_000;
  server.requestTimeout = 10_000;
  try { await once(server, 'listening'); }
  catch (error) { await worker.terminate(); throw error; }
  return {
    address: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    inspect: async (connections: string[], batchId: string, itemId: string) =>
      await call({ kind: 'inspect', connections, batchId, itemId }) as Inspect,
    async close() {
      try {
        await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
        if (!closed) worker.postMessage({ kind: 'stop' });
        await stopped;
      } finally { await worker.terminate(); }
    },
  };
}
