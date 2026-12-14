import { basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { NewsroomDatabase } from '../../../src/server/db';
import { DurableJobs } from '../../../src/server/durableJobs';
import { runScheduledWrites } from '../../../src/server/scheduledBusinessWrites';
import { taskAutomationReceiptPrefix } from '../../../src/server/taskAutomationRuntimeWorker';

const [dir, schema, identity, job, mode] = process.argv.slice(2);
if (process.env.NODE_ENV !== 'test' || dirname(dir) !== tmpdir() || !basename(dir).startsWith('nrcs-test-') ||
    !/^(sqlite|madar_test_[a-f0-9]{12})$/.test(schema) || !identity || !/^[a-f0-9]{64}$/.test(job) || !process.send) {
  throw Error('Expected the isolated automation fixture');
}
const db = new NewsroomDatabase(dir, schema === 'sqlite' ? undefined : { engine: 'postgresql', schema },
  schema === 'sqlite' ? undefined : process.env.POSTGRES_TEST_URL, identity);
if (identity !== db.dbId || !db.getMeta(taskAutomationReceiptPrefix + job)) throw Error('Unexpected task automation job');
// Keep the writer alive until the parent terminates it without cleanup.
process.on('message', () => {});
const work = async () => {
  await runScheduledWrites(db, { job: 'workReminders' });
  process.send!('committed');
};
if (mode === 'queue' && schema !== 'sqlite') {
  const jobs = new DurableJobs(process.env.POSTGRES_TEST_URL!, schema, () => {});
  await jobs.initialize();
  jobs.register('workReminders', async () => {
    await work();
    await new Promise<void>(() => {}); // Terminated after commit, before acknowledging the BullMQ job.
  }, 'newsroom');
  await jobs.enqueue('workReminders');
  await jobs.start();
} else {
  await work();
}
