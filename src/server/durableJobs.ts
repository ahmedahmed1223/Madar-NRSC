import { createHash } from 'node:crypto';
import { createPostgresBackend, runMigrations, withBackend } from 'bullmq';
import { Client } from 'pg';
import { logger } from './logger';
import { queueProblem } from './queueHealth';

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
type Stage = 'producer' | 'worker';
type Delivery = ReturnType<Producer['add']>;
type ProducerSlot = { queue: Producer; ready: Promise<void>; writes: Set<Delivery>; pendingError?: Error };

export class DurableJobs {
  readonly schema: string;
  private readonly connection;
  private readonly handlers = new Map<string, JobHandler>();
  private readonly producers = new Map<JobLane, ProducerSlot>();
  private readonly draining = new Map<JobLane, Promise<void>>();
  private readonly deliveries = new Map<string, Promise<Awaited<Delivery> | undefined>>();
  private readonly workers = new Map<JobLane, Consumer>();
  private readonly starting = new Map<JobLane, Promise<void>>();
  private readonly restarts = new Map<JobLane, ReturnType<typeof setTimeout>>();
  private initialization?: Promise<void>;
  private shutdown?: Promise<void>;
  private closed = false;

  constructor(private readonly connectionString: string, workspaceSchema: string,
    private readonly onError: (error: unknown, lane: JobLane, stage: Stage, job?: string) => void,
    private readonly onSuccess?: (lane: JobLane, stage: Stage, job?: string) => void) {
    this.schema = backgroundJobSchema(workspaceSchema);
    this.connection = {
      connectionString, schema: this.schema, max: 3, allowExitOnIdle: true,
      application_name: 'madar-background-jobs', connectionTimeoutMillis: 3500,
      query_timeout: 10_000, statement_timeout: 8000, lock_timeout: 3000,
    };
  }

  initialize() {
    if (this.closed) return Promise.resolve();
    return this.initialization ??= this.initializeQueues().catch(error => {
      this.initialization = undefined;
      throw error;
    });
  }

  private async initializeQueues() {
    const client = new Client({ connectionString: this.connectionString,
      connectionTimeoutMillis: 3500, query_timeout: 15_000, statement_timeout: 12_000, lock_timeout: 5000,
      application_name: 'madar-job-schema',
    });
    // BullMQ checks the schema in the producer constructor, so install before creating producers.
    try {
      await client.connect();
      await runMigrations(client, this.schema);
    } finally { await client.end(); }
    for (const lane of Object.keys(LANES) as JobLane[]) await this.producer(lane);
  }

  private async producer(lane: JobLane) {
    const previous = this.draining.get(lane);
    if (previous) await previous;
    if (this.closed) return;
    let slot = this.producers.get(lane);
    if (!slot) {
      const queue = newProducer(LANES[lane].queue, this.connection);
      const current: ProducerSlot = { queue, ready: Promise.resolve().then(() => queue.waitUntilReady()), writes: new Set() };
      queue.on('error', error => {
        if (this.closed || this.producers.get(lane) !== current) return;
        // A pool error may also reject an add. Report a failing job once, retaining idle errors.
        if (current.writes.size) current.pendingError = error;
        else this.onError(error, lane, 'producer');
      });
      this.producers.set(lane, current);
      slot = current;
    }
    try { await slot.ready; }
    catch (error) {
      // BullMQ memoizes the readiness promise, including a rejection.
      this.retire(lane, slot);
      throw error;
    }
    return slot;
  }

  private retire(lane: JobLane, slot: ProducerSlot) {
    if (this.producers.get(lane) !== slot) return;
    this.producers.delete(lane);
    // PostgreSQL can leave a query started during close() unsettled. Drain sibling writes first.
    this.draining.set(lane, Promise.allSettled([...slot.writes]).then(() => slot.queue.close())
      .catch(() => {}).finally(() => this.draining.delete(lane)));
  }

  register(name: string, run: JobHandler['run'], lane: JobLane = 'services') {
    this.handlers.set(name, { run, lane });
  }

  async start() {
    const lanes = new Set([...this.handlers.values()].map(handler => handler.lane));
    await Promise.all([...lanes].map(lane => this.startLane(lane)));
  }

  private startLane(lane: JobLane) {
    const pending = this.starting.get(lane);
    if (pending) return pending;
    if (this.workers.has(lane) || this.closed) return Promise.resolve();
    const opening = this.openWorker(lane).finally(() => this.starting.delete(lane));
    this.starting.set(lane, opening);
    return opening;
  }

  private async openWorker(lane: JobLane) {
    const { queue, concurrency } = LANES[lane];
    const processed = new WeakSet<object>();
    const worker = new Worker(queue, async job => {
      const handler = this.handlers.get(job.name);
      // A retired or now-disabled periodic job has no work to perform.
      if (!handler || handler.lane !== lane) return;
      try { await handler.run(); processed.add(job); }
      catch {
        logger.error('Scheduled job failed', { job: job.name, lane });
        throw new Error('Madar scheduled job failed');
      }
    }, { connection: this.connection, concurrency, autorun: false, maxStalledCount: 2, runRetryDelay: 5_000 });
    this.workers.set(lane, worker);
    // PostgreSQL rebuilds LISTEN itself. Do not interrupt an active job on a pool error.
    worker.on('error', error => {
      if (!this.closed && this.workers.get(lane) === worker) this.onError(error, lane, 'worker');
    });
    worker.on('completed', job => {
      if (processed.delete(job) && this.workers.get(lane) === worker) this.onSuccess?.(lane, 'worker', job.name);
    });
    try { await worker.waitUntilReady(); }
    catch (error) {
      await worker.close(true).catch(() => {});
      this.workers.delete(lane);
      throw error;
    }
    const stopped = async (error: unknown) => {
      if (this.closed || this.workers.get(lane) !== worker) return;
      this.onError(error, lane, 'worker');
      await worker.close().catch(() => {});
      this.workers.delete(lane);
      this.restart(lane);
    };
    if (!this.closed) void worker.run().then(() => stopped(new Error('Worker stopped')), stopped);
  }

  private restart(lane: JobLane) {
    if (this.closed || this.restarts.has(lane)) return;
    const timer = setTimeout(() => {
      this.restarts.delete(lane);
      void this.startLane(lane).catch(error => {
        if (this.closed) return;
        this.onError(error, lane, 'worker');
        this.restart(lane);
      });
    }, 5_000);
    timer.unref();
    this.restarts.set(lane, timer);
  }

  async enqueue(name: string) {
    const handler = this.handlers.get(name);
    if (this.closed || !handler) return;
    const pending = this.deliveries.get(name);
    if (pending) return pending;
    const delivery = this.deliver(name, handler.lane).finally(() => this.deliveries.delete(name));
    this.deliveries.set(name, delivery);
    return delivery;
  }

  private async deliver(name: string, lane: JobLane) {
    let slot: ProducerSlot | undefined;
    let write: Delivery | undefined;
    let job: Awaited<Delivery>;
    try {
      if (!this.initialization) throw new Error('Madar job queue has not been initialized');
      await this.initialization;
      // A sibling write can retire this pool between readiness and the continuation below.
      do { slot = await this.producer(lane); }
      while (slot && this.producers.get(lane) !== slot);
      if (!slot || this.closed) return;
      const { queue } = slot;
      write = Promise.resolve().then(() => queue.add(name, {}, {
        deduplication: { id: name }, attempts: 5, backoff: { type: 'exponential', delay: 5_000 },
        removeOnComplete: { age: 3600, count: 100 }, removeOnFail: { age: 86400, count: 200 },
      }));
      slot.writes.add(write);
      job = await write;
    } catch (error) {
      if (slot && slot.pendingError === error) slot.pendingError = undefined;
      this.onError(error, lane, 'producer', name);
      // Never resubmit a rejected write: its acknowledgment may have been lost after COMMIT.
      if (slot && ['connection', 'timeout', 'unavailable'].includes(queueProblem(error).fault)) this.retire(lane, slot);
      throw error;
    } finally {
      if (slot && write) {
        slot.writes.delete(write);
        if (!slot.writes.size && slot.pendingError && !this.closed) {
          this.onError(slot.pendingError, lane, 'producer');
          slot.pendingError = undefined;
        }
      }
    }
    this.onSuccess?.(lane, 'producer', name);
    return job;
  }

  close() {
    if (this.shutdown) return this.shutdown;
    this.closed = true;
    this.restarts.forEach(clearTimeout);
    this.restarts.clear();
    return this.shutdown = this.drain();
  }

  private async drain() {
    await Promise.allSettled([this.initialization, ...this.starting.values(), ...this.deliveries.values()]);
    await Promise.allSettled([
      ...[...this.workers.values()].map(worker => worker.close()),
      ...[...this.producers.values()].map(slot => slot.queue.close()),
      ...this.draining.values(),
    ]);
  }
}
