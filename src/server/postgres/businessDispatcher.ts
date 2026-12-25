import path from 'node:path';
import { channel } from 'node:diagnostics_channel';
import { businessTraceChannel, businessTraceEnabled, summarizeBusinessTrace } from './businessTrace';
import { Worker } from 'node:worker_threads';
import type { Operations } from './businessOperations';
import { DatabaseMaintenanceBusy } from '../databaseMaintenance';
import { BusinessWriteError, type BusinessOutput, type PostgresWork, type BusinessResponse, type BusinessWorkerOptions } from './businessCommands';

let developmentSource: Promise<string> | undefined;
function buildDevelopmentWorker() {
  developmentSource ??= import('esbuild').then(async ({ build }) => {
    const result = await build({
      entryPoints: [path.resolve('src/server/postgres/businessWorker.ts')],
      bundle: true, platform: 'node', format: 'cjs', packages: 'external', write: false,
    });
    return result.outputFiles[0].text;
  }).catch(error => {
    developmentSource = undefined;
    throw error;
  });
  return developmentSource;
}

/** One bounded queue for the database's business transactions. The web event loop does not wait on a futex. */
export class PostgresBusinessDispatcher {
  private worker?: Worker;
  private queue = Promise.resolve();
  private pending = 0;
  private closed = false;

  constructor(private readonly options: BusinessWorkerOptions) {}

  dispatch<K extends keyof Operations>(request: PostgresWork<K>) {
    if (this.closed || this.pending >= 96) throw new DatabaseMaintenanceBusy('PostgreSQL business writer is busy');
    this.pending++;
    const queuedAt = businessTraceEnabled(this.options.schema, this.options.connectionString) ? performance.now() : undefined;
    const work = this.queue.then(() => this.run(request, queuedAt));
    this.queue = work.then(() => {}, () => {});
    return work.finally(() => { this.pending--; });
  }

  close() {
    this.closed = true;
    if (this.worker) void this.worker.terminate().catch(() => {});
    this.worker = undefined;
  }

  private async start() {
    const compiled = typeof __filename === 'string' && path.extname(__filename) === '.cjs';
    const source = compiled ? path.join(path.dirname(__filename), 'business-worker.cjs') : await buildDevelopmentWorker();
    if (this.closed) throw new DatabaseMaintenanceBusy('PostgreSQL business writer is closed');
    const worker = new Worker(source, { eval: !compiled, workerData: this.options, execArgv: [] });
    this.worker = worker;
    worker.on('error', () => {});
    worker.once('exit', () => { if (this.worker === worker) this.worker = undefined; });
    worker.unref();
    return worker;
  }

  private async run<K extends keyof Operations>(request: PostgresWork<K>, queuedAt?: number): Promise<BusinessOutput> {
    if (this.closed) throw new DatabaseMaintenanceBusy('PostgreSQL business writer is closed');
    const worker = this.worker ?? await this.start();
    // A killed worker cannot prove whether PostgreSQL received COMMIT. No transport retry is safe.
    const unknown = () => new BusinessWriteError(503, 'تعذّر تأكيد نتيجة الحفظ. حدّث السجل قبل إعادة المحاولة.', 'WRITE_UNCONFIRMED');
    return new Promise((resolve, reject) => {
      const finish = (result?: BusinessResponse, error?: unknown) => {
        clearTimeout(timeout);
        worker.off('message', onMessage);
        worker.off('error', onLost);
        worker.off('exit', onLost);
        worker.unref();
        if (error) reject(error);
        else if (result?.ok) resolve(result.output);
        else if (result?.ok === false && result.unavailable) reject(new DatabaseMaintenanceBusy('PostgreSQL business transaction did not start'));
        else if (result?.ok === false && result.status && result.message) reject(new BusinessWriteError(result.status, result.message, result.code));
        else reject(unknown());
      };
      let sentAt = 0;
      const onMessage = (response: BusinessResponse) => {
        if (queuedAt !== undefined && response.trace) {
          channel(businessTraceChannel).publish(summarizeBusinessTrace(queuedAt, sentAt, performance.now(), response.trace));
        }
        finish(response);
      };
      const onLost = () => {
        if (this.worker === worker) this.worker = undefined;
        finish(undefined, unknown());
      };
      const timeout = setTimeout(() => {
        // Wait for termination before releasing the queue to a replacement.
        void worker.terminate().then(onLost, onLost);
      }, 'job' in request ? 120_000 : 30_000);
      worker.ref();
      worker.once('message', onMessage);
      worker.once('error', onLost);
      worker.once('exit', onLost);
      try {
        if (queuedAt !== undefined) sentAt = performance.now();
        worker.postMessage(request);
      }
      catch { onLost(); }
    });
  }
}
