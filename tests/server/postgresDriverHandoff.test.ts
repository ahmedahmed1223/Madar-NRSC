import { beforeEach, expect, it, vi } from 'vitest';
import { PostgresDatabase } from '../../src/server/postgres/driver';

const replyGate = vi.hoisted(() => new Int32Array(new SharedArrayBuffer(2 * Int32Array.BYTES_PER_ELEMENT)));

vi.mock('node:worker_threads', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:worker_threads')>();
  const source = `
    const { workerData } = require('node:worker_threads');
    const { port } = workerData;
    const signal = new Int32Array(workerData.signal);
    const gate = new Int32Array(workerData.replyGate);
    port.on('message', request => {
      if (request.kind === 'query') Atomics.add(gate, 1, 1);
      if (request.text === 'never signal') return;
      Atomics.store(gate, 0, 0);
      Atomics.store(signal, 0, 1);
      Atomics.notify(signal, 0);
      if (request.text === 'never reply') return;
      Atomics.wait(gate, 0, 0);
      const result = request.kind === 'query'
        ? { rows: [{ value: 1 }], rowCount: 1, command: 'SELECT', fields: [] }
        : undefined;
      port.postMessage({ ok: true, result });
    });
  `;

  return {
    ...real,
    Worker: class ReplyWorker extends real.Worker {
      constructor(_source: string, options: import('node:worker_threads').WorkerOptions) {
        super(source, { ...options, workerData: { ...options.workerData, replyGate: replyGate.buffer } });
      }
    },
    receiveMessageOnPort(port: Parameters<typeof real.receiveMessageOnPort>[0]) {
      const message = real.receiveMessageOnPort(port);
      if (!message) {
        // Let the real worker publish only after this thread has observed the empty queue.
        Atomics.store(replyGate, 0, 1);
        Atomics.notify(replyGate, 0);
      }
      return message;
    },
  };
});

beforeEach(() => replyGate.fill(0));

it('receives a PostgreSQL worker reply posted after its notification without re-sending', () => {
  const db = new PostgresDatabase('fixture', { timeoutMs: 3000 });
  try {
    expect(db.query('SELECT 1').rows).toEqual([{ value: 1 }]);
    expect(Atomics.load(replyGate, 1)).toBe(1);
    expect(db.open).toBe(true);
  } finally {
    db.close();
  }
});

it.each([
  ['never signal', 'WORKER_TIMEOUT'],
  ['never reply', 'CONNECTION_LOST'],
])('closes the session if the worker will %s', (query, code) => {
  // Allow worker startup under the full parallel suite; failures below still exercise a bounded RPC.
  const db = new PostgresDatabase('fixture', { timeoutMs: 2000 });
  try {
    expect(() => db.query(query)).toThrow(expect.objectContaining({ code }));
    expect(db.open).toBe(false);
    expect(() => db.query('SELECT 1')).toThrow(expect.objectContaining({ code: 'CONNECTION_LOST' }));
    expect(Atomics.load(replyGate, 1)).toBe(1);
  } finally {
    db.close();
  }
});
