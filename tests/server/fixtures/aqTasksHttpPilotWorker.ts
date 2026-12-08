import { createHash, createPublicKey } from 'node:crypto';
import { parentPort, workerData } from 'node:worker_threads';
import { createAqDatabaseReceiptStore } from '../../../src/server/aqTasksDatabaseReceipts';
import { AqPhase1Error } from '../../../src/server/aqTasksPhase1';
import { receiveAqBatch } from '../../../src/server/aqTasksReceipts';
import { NewsroomDatabase } from '../../../src/server/db';
import type { PilotInput, PilotOptions } from './aqTasksHttpPilot';

const options = workerData as PilotOptions & { postgresUrl?: string };
if (process.env.NODE_ENV !== 'test' || !parentPort) throw new Error('AQ pilot worker is test-only');
const port = parentPort;
const target = options.engine === 'postgresql' ? { engine: 'postgresql', schema: options.schema } as const : undefined;
const db = new NewsroomDatabase(options.dir, target, options.postgresUrl);
const stationId = 'fixture-istanbul';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const namespace = (connectionId: string) => 'aq-tasks.phase1.' + hash(connectionId);
if (!db.getRow('settings', 'singleton')) db.writeRow('settings', 'singleton', {
  stations: [{ id: stationId, name: 'إسطنبول تدريب' }],
}, 0, null);
for (const id of ['fixture-a', 'fixture-b']) if (!db.getRow('users', id)) db.writeRow('users', id, {
  id, fullName: id, stationId, isActive: true,
}, 0, null);
const sources = new Map(options.connections.map(({ publicKey, employeeId, ...config }) => [config.keyId, {
  policy: { ...config, enabled: true, publicKey: createPublicKey(publicKey) },
  store: createAqDatabaseReceiptStore(db, { connectionId: config.connectionId, stationId,
    resolveConfirmedEmployee: id => id === 57 ? employeeId : undefined }),
}]));
let failReceipt = options.failReceiptOnce === true;
const write = db.setMeta.bind(db);
db.setMeta = (key, value) => {
  if (failReceipt && key.startsWith(namespace('pilot-a') + '.receipt.')) {
    failReceipt = false;
    throw new Error('synthetic rollback before receipt');
  }
  write(key, value);
};
port.on('message', (message: (PilotInput & { serial: number }) | { kind: 'stop' }) => {
  if (message.kind === 'stop') { db.close(); port.close(); return; }
  try {
    let value: unknown;
    if (message.kind === 'ingest') {
      const source = sources.get(String(message.input.keyId));
      if (!source) throw new AqPhase1Error('unauthorized');
      value = receiveAqBatch({ ...message.input, body: Buffer.from(message.input.body) }, source.policy, source.store, options.now);
    } else {
      const allowed = new Set(options.connections.map(source => source.connectionId));
      if (message.connections.length > 2 || !message.connections.every(connection => allowed.has(connection))) throw new Error('Invalid query');
      const read = (connection: string, type: 'item' | 'receipt', id: string) => {
        const stored = db.getMeta(namespace(connection) + '.' + type + '.' + hash(id));
        return stored && JSON.parse(stored);
      };
      value = {
        itemEmployees: message.connections.map(connection => read(connection, 'item', message.itemId)?.employeeId ?? null),
        receipts: message.connections.map(connection => read(connection, 'receipt', message.batchId)?.receipt ?? null),
      };
    }
    port.postMessage({ serial: message.serial, value });
  } catch (error) {
    const code = error instanceof AqPhase1Error ? error.code :
      error instanceof Error && 'code' in error && error.code === 'batch_conflict' ? 'batch_conflict' : 'receipt_unavailable';
    port.postMessage({ serial: message.serial, code });
  }
});
port.postMessage({ ready: true });
