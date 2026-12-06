import { createHash } from 'node:crypto';
import { createPostgresBackend, runMigrations, withBackend } from 'bullmq';
import { Client } from 'pg';

const { Queue, Worker } = withBackend(createPostgresBackend);
const QUEUE = 'scheduled-work';
type JobHandler = () => Promise<unknown>;

/** Each Madar deployment gets its own queue schema even when several share a database. */
export const backgroundJobSchema = (workspaceSchema: string) =>
  'madar_jobs_' + createHash('sha256').update(workspaceSchema).digest('hex').slice(0, 16);

export class DurableJobs {
  private readonly handlers = new Map<string, JobHandler>();
  private readonly queue;
  private worker?: InstanceType<typeof Worker>;
  private closed = false;

  constructor(private readonly connectionString: string, workspaceSchema: string, private readonly reportError: () => void) {
    this.schema = backgroundJobSchema(workspaceSchema);
    this.connection = {
      connectionString, schema: this.schema, max: 3, allowExitOnIdle: true,
      application_name: 'madar-background-jobs', connectionTimeoutMillis: 3500,
      statement_timeout: 8000, lock_timeout: 3000,
    };
    this.queue = new Queue<Record<string, never>>(QUEUE, { connection: this.connection });
    this.queue.on('error', this.reportError);
  }

  readonly schema: string;
  private readonly connection;

  async initialize() {
    const client = new Client({ connectionString: this.connectionString,
      connectionTimeoutMillis: 3500, statement_timeout: 12_000, lock_timeout: 5000,
      application_name: 'madar-job-schema',
    });
    // Install with the existing application role. No superuser or Redis service is needed.
    try {
      await client.connect();
      await runMigrations(client, this.schema);
    } finally { await client.end(); }
    await this.queue.waitUntilReady();
  }

  register(name: string, run: JobHandler) {
    this.handlers.set(name, run);
  }

  async start() {
    if (this.worker || this.closed) return;
    const worker = new Worker(QUEUE, async job => {
      const handler = this.handlers.get(job.name);
      // A retired or now-disabled periodic job has no work to perform.
      if (!handler) return;
      try { await handler(); }
      catch { throw new Error('Madar scheduled job failed'); }
    }, { connection: this.connection, concurrency: 2, autorun: false, maxStalledCount: 2 });
    this.worker = worker;
    worker.on('error', this.reportError);
    await worker.waitUntilReady();
    void worker.run().catch(this.reportError);
  }

  async enqueue(name: string) {
    if (this.closed || !this.handlers.has(name)) return;
    return this.queue.add(name, {}, {
      deduplication: { id: name },
      attempts: 5, backoff: { type: 'exponential', delay: 5_000 },
      removeOnComplete: { age: 3600, count: 100 },
      removeOnFail: { age: 86400, count: 200 },
    });
  }

  async close() {
    this.closed = true;
    await Promise.allSettled([this.worker?.close(), this.queue.close()]);
  }
}
