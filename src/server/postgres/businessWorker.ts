import { parentPort, workerData } from 'node:worker_threads';
import { currentBusinessActor } from '../auth';
import { NewsroomDatabase } from '../db';
import { SyncService } from '../sync';
import { BusinessWriteError, sessionChanged, type BusinessRequest, type BusinessResponse, type BusinessWorkerOptions } from './businessCommands';
import { PostgresError } from './driver';

const options = workerData as BusinessWorkerOptions;
// The web process keeps the schema's server lease. This connection only serves queued transactions.
const db = new NewsroomDatabase(options.dataDir, { engine: 'postgresql', schema: options.schema },
  options.connectionString, options.databaseId, options.storedSecrets, { businessWorker: true });
const port = parentPort!;

port.on('message', (request: BusinessRequest) => {
  let reply: BusinessResponse;
  try {
    const output = db.transaction(() => {
      const before = db.currentRev();
      const auth = currentBusinessActor(db, request.actor, true);
      if (!auth) return { result: sessionChanged, revision: before, collections: [] };
      const { command, actor } = request;
      const sync = new SyncService(db, options.dataDir, 0, request.flags);
      const result = command.kind === 'sync' ? sync.apply(auth, [command.input.op], actor.ip, false)[0]
        : command.kind === 'restore' ? sync.restoreTrashLocal(auth, command.input.collection, command.input.id, command.input.baseV, actor.ip)
          : sync.createAccountLocal(auth, command.input.id, command.input.profile, command.input.credentials, actor.ip);
      const revision = db.currentRev();
      return { result, revision, collections: revision > before ? db.changedCollectionsSince(before) : [] };
    });
    reply = { ok: true, output };
  } catch (error) {
    if (error instanceof BusinessWriteError) reply = { ok: false, status: error.status, message: error.message, code: error.code };
    else if (error instanceof PostgresError && ['55P03', '40001', '40P01'].includes(error.code)) reply = { ok: false, unavailable: true };
    else reply = { ok: false };
  }
  port.postMessage(reply);
  if (db.postgresWriterLost) port.close();
});
