import { EventEmitter } from 'node:events';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DurableJobs } from '../../src/server/durableJobs';
import { logger } from '../../src/server/logger';

vi.mock('pg', () => ({ Client: class { async connect() {} async end() {} } }));
vi.mock('../../src/server/logger', () => ({ logger: { error: vi.fn() } }));
vi.mock('bullmq', () => ({
  createPostgresBackend: vi.fn(), runMigrations: vi.fn(),
  withBackend: () => ({
    Queue: class { constructor(name: string) {
      const resource = producer(name);
      producers.push(resource);
      return resource;
    } },
    Worker: class { constructor(name: string, process: Process) {
      const resource = worker(name, process);
      workers.push(resource);
      return resource;
    } },
  }),
}));

function gate<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
type Process = (job: { name: string }) => Promise<void>;
const producers: ReturnType<typeof producer>[] = [];
const workers: ReturnType<typeof worker>[] = [];
const queueReady = vi.fn(async () => {});
const workerReady = vi.fn(async () => {});
function producer(name: string) {
  return Object.assign(new EventEmitter(), {
    name, waitUntilReady: queueReady, close: vi.fn(async () => {}),
    add: vi.fn(async (job: string) => ({ id: job })),
  });
}
function worker(name: string, process: Process) {
  const loop = gate<void>();
  return Object.assign(new EventEmitter(), {
    name, process, loop, waitUntilReady: workerReady,
    run: vi.fn(() => loop.promise), close: vi.fn(async () => { loop.resolve(); }),
  });
}

const failed = vi.fn();
const succeeded = vi.fn();
let jobs: DurableJobs;
beforeEach(async () => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  producers.length = workers.length = 0;
  jobs = new DurableJobs('postgres://fixture', 'isolation', failed, succeeded);
  await Promise.all([jobs.initialize(), jobs.initialize()]);
  expect(producers).toHaveLength(2);
  jobs.register('long', async () => {});
  jobs.register('daily', async () => {});
});
afterEach(async () => { await jobs.close(); vi.useRealTimers(); });

it('drains concurrent adds before replacing one pool and never replays a lost acknowledgement', async () => {
  const queue = producers.find(item => item.name === 'scheduled-work')!;
  const held = gate<{id: string}>();
  const disconnected = Object.assign(new Error('lost acknowledgement'), { code: 'ECONNRESET' });
  queue.add.mockImplementationOnce(() => held.promise).mockImplementationOnce(async () => {
    queue.emit('error', disconnected);
    throw disconnected;
  });
  const pending = jobs.enqueue('long');
  const burst = await Promise.allSettled(Array.from({ length: 8 }, () => jobs.enqueue('daily')));
  try {
    expect(burst.every(result => result.status === 'rejected')).toBe(true);
    expect(queue.add).toHaveBeenCalledTimes(2);
    expect(failed.mock.calls).toEqual([[disconnected, 'services', 'producer', 'daily']]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(queue.close).not.toHaveBeenCalled();
    expect(succeeded).not.toHaveBeenCalled();
  } finally { held.resolve({ id: 'existing' }); }
  await expect(pending).resolves.toEqual({ id: 'existing' });
  await vi.advanceTimersByTimeAsync(60_000);
  expect(producers).toHaveLength(2);
  expect(queue.close).toHaveBeenCalledTimes(1);
  expect(failed).toHaveBeenCalledTimes(1);
  const unavailable = Object.assign(new Error('unavailable'), { code: 'ECONNREFUSED' });
  queueReady.mockRejectedValueOnce(unavailable);
  await expect(jobs.enqueue('daily')).rejects.toBe(unavailable);
  expect(producers[2].add).not.toHaveBeenCalled();
  expect(succeeded.mock.calls).toEqual([['services', 'producer', 'long']]);
  await Promise.all([jobs.enqueue('long'), jobs.enqueue('daily'), jobs.enqueue('daily')]);
  expect(producers).toHaveLength(4);
  expect(producers[2].close).toHaveBeenCalledTimes(1);
  expect(producers[3].add).toHaveBeenCalledTimes(2);
  expect(producers[3].add).toHaveBeenCalledWith('daily', {}, expect.objectContaining({deduplication: {id: 'daily'}}));
  expect(succeeded).toHaveBeenCalledWith('services', 'producer', 'daily');
  queue.emit('error', disconnected);
  expect(failed).toHaveBeenCalledTimes(2);
  producers[3].emit('error', disconnected);
  expect(failed).toHaveBeenCalledWith(disconnected, 'services', 'producer');
});

it('keeps the live worker on a connection event and only credits completed work', async () => {
  const held = gate<void>();
  jobs.register('long', () => held.promise);
  await Promise.all([jobs.start(), jobs.start()]);
  const active = workers[0];
  const job = { name: 'long' };
  const processing = active.process(job);
  const outage = new Error('pool disconnected');
  active.emit('error', outage);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(workers).toHaveLength(1);
  expect(active.close).not.toHaveBeenCalled();
  expect(failed.mock.calls).toEqual([[outage, 'services', 'worker']]);
  held.resolve();
  await processing;
  const retired = { name: 'disabled' };
  await active.process(retired);
  active.emit('completed', retired);
  expect(succeeded).not.toHaveBeenCalled();
  active.emit('completed', job);
  active.emit('completed', job);
  expect(succeeded.mock.calls).toEqual([['services', 'worker', 'long']]);
});

it('retains a healthy pool when one transaction hits a lock timeout', async () => {
  const queue = producers.find(item => item.name === 'scheduled-work')!;
  const contention = Object.assign(new Error('lock timeout'), { code: '55P03' });
  queue.add.mockRejectedValueOnce(contention);
  await expect(jobs.enqueue('daily')).rejects.toBe(contention);
  expect(failed.mock.calls).toEqual([[contention, 'services', 'producer', 'daily']]);
  await expect(jobs.enqueue('long')).resolves.toEqual({ id:'long' });
  expect(queue.close).not.toHaveBeenCalled();
  expect(producers).toHaveLength(2);
});

it('keeps handler failures out of connection monitoring and raw exception text out of logs', async () => {
  jobs.register('daily', async () => { throw new Error('sensitive notification body'); });
  await jobs.start();
  const item = { name: 'daily' };
  await expect(workers[0].process(item)).rejects.toThrow(/^Madar scheduled job failed$/);
  workers[0].emit('failed', item, new Error('handler failed'));
  expect(logger.error).toHaveBeenCalledWith('Scheduled job failed', { job: 'daily', lane: 'services' });
  expect(failed).not.toHaveBeenCalled();
  expect(succeeded).not.toHaveBeenCalled();
});

it('restarts only a stopped worker, discards failed readiness and cancels restart on close', async () => {
  await jobs.start();
  const stopped = new Error('worker stopped');
  workers[0].loop.reject(stopped);
  workerReady.mockRejectedValueOnce(new Error('still unavailable'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect(workers).toHaveLength(3);
  expect(workers[0].close).toHaveBeenCalledTimes(1);
  expect(workers[1].close).toHaveBeenCalledTimes(1);
  expect(workers[1].run).not.toHaveBeenCalled();
  expect(workers[2].run).toHaveBeenCalledTimes(1);
  expect(succeeded).not.toHaveBeenCalled();
  workers[0].emit('error', stopped);
  expect(failed).toHaveBeenCalledTimes(2);
  workers[2].loop.resolve();
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([jobs.close(), jobs.close()]);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(workers).toHaveLength(3);
  for (const queue of producers) expect(queue.close).toHaveBeenCalledTimes(1);
});
