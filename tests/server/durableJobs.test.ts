import { randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { expect, it, vi } from 'vitest';
import { backgroundJobSchema, DurableJobs } from '../../src/server/durableJobs';

const connectionString = process.env.POSTGRES_TEST_URL;
const postgres = connectionString ? it : it.skip;

postgres('BullMQ retains a pending PostgreSQL job across restart, deduplicates and retries it', async () => {
  const workspace = 'job_test_' + randomBytes(6).toString('hex');
  const error = vi.fn();
  const producer = new DurableJobs(connectionString!, workspace, error);
  const consumer = new DurableJobs(connectionString!, workspace, error);
  const attempts: string[] = [];
  try {
    await producer.initialize();
    producer.register('notify', async () => { throw new Error('Producer must not run jobs'); });
    const queued = await producer.enqueue('notify');
    expect(queued?.id).toBeTruthy();
    const duplicate = await producer.enqueue('notify');
    expect(duplicate?.id).toBe(queued?.id);
    await producer.close();

    // Simulate a new process that has no in-memory state from the producer.
    await consumer.initialize();
    consumer.register('notify', async () => {
      attempts.push('notify');
      if (attempts.length === 1) throw new Error('Simulated intermittent delivery error');
    });
    await consumer.start();
    await expect.poll(() => attempts.length, { timeout: 12_000, interval: 50 }).toBe(2);
    expect(error).not.toHaveBeenCalled();
  } finally {
    await Promise.allSettled([consumer.close(), producer.close()]);
    const db = new Client({ connectionString });
    try {
      await db.connect();
      await db.query(`DROP SCHEMA IF EXISTS "${backgroundJobSchema(workspace)}" CASCADE`);
    } finally { await db.end(); }
  }
}, 25000);
