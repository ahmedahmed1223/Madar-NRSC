import { createHash } from 'node:crypto';
import { createPostgresBackend, runMigrations, withBackend } from 'bullmq';
import { Client } from 'pg';
import { logger } from './logger';

const { Queue, Worker } = withBackend(createPostgresBackend);
const LANES = {
  newsroom: { queue: 'newsroom-periodic', concurrency: 1 },
  services: { queue: 'scheduled-work', concurrency: 2 },
};
export type JobLane = keyof typeof LANES;
type JobHandler = { run: () => Promise<unknown>; lane: JobLane };

/** Each Madar deployment gets its own queue schema even when several share a database. */
export const backgroundJobSchema = (workspaceSchema: string) =>
  'madar_jobs_' + createHash('sha256').update(workspaceSchema).digest('hex').slice(0, 16);

const newProducer = (name: string, connection: ConstructorParameters<typeof Queue>[1]['connection']) =>
  new Queue<Record<string, never>>(name, { connection });
type Producer = ReturnType<typeof newProducer>;
type Consumer = InstanceType<typeof Worker>;

export class DurableJobs {
  readonly schema: string;
  private readonly connection;
  private readonly handlers = new Map<string, JobHandler>();
  private readonly producers = new Map<JobLane, Producer>();
  private readonly workers = new Map<JobLane, Consumer>();
  private readonly restarts = new Map<JobLane, ReturnType<typeof setTimeout>>();
  private closed = false;

  constructor(private readonly connectionString: string, workspaceSchema: string, private readonly reportError: () => void) {
    this.schema = backgroundJobSchema(workspaceSchema);
    this.connection = {
      connectionString, schema: this.schema, max: 3, allowExitOnIdle: true,
      application_name: 'madar-background-jobs', connectionTimeoutMillis: 3500,
      query_timeout: 10_000, statement_timeout: 8000, lock_timeout: 3000,
    };
  }

  async initialize() {
    const client = new Client({ connectionString: this.connectionString,
      connectionTimeoutMillis: 3500, query_timeout: 15_000, statement_timeout: 12_000, lock_timeout: 5000,
      application_name: 'madar-job-schema',
    });
    // BullMQ checks the schema in the producer constructor, so install before creating producers.
    try {
      await client.connect();
      await runMigrations(client, this.schema);
    } finally { await client.end(); }
    for (const lane of Object.keys(LANES) as JobLane[]) {
      const queue = newProducer(LANES[lane].queue, this.connection);
      queue.on('error', this.reportError);
      this.producers.set(lane, queue);
      await queue.waitUntilReady();
    }
  }

  register(name: string, run: JobHandler['run'], lane: JobLane = 'services') {
    this.handlers.set(name, { run, lane });
  }

  async start() {
    const lanes = new Set([...this.handlers.values()].map(handler => handler.lane));
    await Promise.all([...lanes].map(lane => this.startLane(lane)));
  }

  private async startLane(lane: JobLane) {
    if (this.workers.has(lane) || this.closed) return;
    const { queue, concurrency } = LANES[lane];
    const worker = new Worker(queue, async job => {
      const handler = this.handlers.get(job.name);
      // A retired or now-disabled periodic job has no work to perform.
      if (!handler || handler.lane !== lane) return;
      try { await handler.run(); }
      catch (err) {
        logger.error('Scheduled job failed', { job: job.name, lane, error: err instanceof Error ? err.message : String(err) });
        throw new Error('Madar scheduled job failed');
      }
    }, { connection: this.connection, concurrency, autorun: false, maxStalledCount: 2 });
    this.workers.set(lane, worker);
    worker.on('error', this.reportError);
    try { await worker.waitUntilReady(); }
    catch (error) {
      await worker.close(true).catch(() => {});
      this.workers.delete(lane);
      throw error;
    }
    if (!this.closed) void worker.run().catch(async () => {
      if (this.closed) return;
      await worker.close(true).catch(() => {});
      this.workers.delete(lane);
      this.restart(lane);
    });
  }

  private restart(lane: JobLane) {
    if (this.closed || this.restarts.has(lane)) return;
    this.reportError();
    const timer = setTimeout(() => {
      this.restarts.delete(lane);
      void this.startLane(lane).catch(() => this.restart(lane));
    }, 30_000);
    timer.unref();
    this.restarts.set(lane, timer);
  }

  async enqueue(name: string) {
    const handler = this.handlers.get(name);
    if (this.closed || !handler) return;
    const queue = this.producers.get(handler.lane);
    if (!queue) throw new Error('Madar job queue has not been initialized');
    return queue.add(name, {}, {
      deduplication: { id: name }, attempts: 5, backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 3600, count: 100 }, removeOnFail: { age: 86400, count: 200 },
    });
  }

  async close() {
    if (this.closed) return;
    this.closed = true;
    this.restarts.forEach(clearTimeout);
    this.restarts.clear();
    await Promise.allSettled([
      ...[...this.workers.values()].map(worker => worker.close()),
      ...[...this.producers.values()].map(queue => queue.close()),
    ]);
  }
}
