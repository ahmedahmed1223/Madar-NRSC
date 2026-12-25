import { parentPort, workerData } from 'node:worker_threads';
import { executeScheduledWrites } from '../scheduledBusinessWrites';
import { executeBusiness } from './businessOperations';
import { NewsroomDatabase } from '../db';
import { StoredSecretConfigurationError } from '../storedSecrets';
import { SyncService } from '../sync';
import { BusinessWriteError, type PostgresWork, type BusinessResponse, type BusinessWorkerOptions } from './businessCommands';
import { PostgresError } from './driver';
import { beginDbTrace, businessTraceEnabled, endDbTrace } from './businessTrace';

const options = workerData as BusinessWorkerOptions;
// The web process keeps the schema's server lease. This connection only serves queued transactions.
const db = new NewsroomDatabase(options.dataDir, { engine: 'postgresql', schema: options.schema },
  options.connectionString, options.databaseId, options.storedSecrets, { businessWorker: options.writerLease });
const port = parentPort!;
const traceEnabled = businessTraceEnabled(options.schema, options.connectionString);

port.on('message', (request: PostgresWork) => {
  const receivedAt = traceEnabled ? performance.now() : undefined;
  const cpuStart = traceEnabled ? process.threadCpuUsage() : undefined;
  if (traceEnabled) beginDbTrace();
  let reply: BusinessResponse;
  try {
    const output = 'job' in request ? executeScheduledWrites(db, request)
      : executeBusiness(db, new SyncService(db, options.dataDir, 0, request.flags, request.taskBlockedLedger,
        false, request.graphicsStudioDrafts === true), request);
    reply = { ok: true, output };
  } catch (error) {
    if (error instanceof BusinessWriteError) reply = { ok: false, status: error.status, message: error.message, code: error.code };
    else if (error instanceof StoredSecretConfigurationError) reply = { ok: false, status: 409, message: error.message, code: 'STORED_SECRETS_KEY_REQUIRED' };
    else if (error instanceof PostgresError && ['55P03', '40001', '40P01'].includes(error.code)) reply = { ok: false, unavailable: true };
    else if (error instanceof PostgresError && /^(22|23|42)/.test(error.code)) {
      reply = { ok: false, status: 500, message: 'تعذّر حفظ المعاملة وأُلغيَت تغييراتها.' };
    } else reply = { ok: false };
  }
  if (receivedAt !== undefined && cpuStart) {
    const cpu = process.threadCpuUsage(cpuStart);
    reply.trace = { receivedAt, completedAt: performance.now(), spans: endDbTrace(), cpuUserMs:cpu.user/1000,cpuSystemMs:cpu.system/1000 };
  }
  port.postMessage(reply);
  if (db.postgresWriterLost || (reply.ok === false && reply.code === 'DATABASE_LEASE_LOST')) {
    db.close();
    port.close();
  }
});
