import { expect, it, vi } from 'vitest';
import { PostgresDatabase } from '../../src/server/postgres/driver';

vi.mock('node:worker_threads', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:worker_threads')>();
  const source = `
    const { workerData } = require('node:worker_threads');
    const { port } = workerData;
    const signal = new Int32Array(workerData.signal);
    const replyBuf = Buffer.from(workerData.replyBuffer);
    function sendInline(payload) {
      const json = JSON.stringify(payload);
      const len = Buffer.byteLength(json, 'utf8');
      replyBuf.write(json, 0, 'utf8');
      Atomics.store(signal, 2, len);
      Atomics.store(signal, 0, 1);
      Atomics.notify(signal, 0);
    }
    port.on('message', request => {
      if (request.kind !== 'query') {
        sendInline({ ok: true });
        return;
      }
      // Simulate a delayed Atomics.notify arriving from the previous RPC while
      // signal[0] is still 0 and signal[2] is -1.
      Atomics.notify(signal, 0);
      setTimeout(() => {
        sendInline({
          ok: true,
          result: { rows: [{ value: 1 }], rowCount: 1, command: 'SELECT', fields: [{ name: 'value', dataTypeID: 23 }] },
        });
      }, 15);
    });
  `;

  return {
    ...real,
    Worker: class SpuriousWakeWorker extends real.Worker {
      constructor(_source: string, options: import('node:worker_threads').WorkerOptions) {
        super(source, options);
      }
    },
  };
});

it('ignores a stale Atomics.notify while signal[0] is still 0 and waits for the inline reply', () => {
  const db = new PostgresDatabase('fixture', { timeoutMs: 2000 });
  try {
    expect(db.query('SELECT 1').rows).toEqual([{ value: 1 }]);
    expect(db.open).toBe(true);
  } finally {
    db.close();
  }
});
