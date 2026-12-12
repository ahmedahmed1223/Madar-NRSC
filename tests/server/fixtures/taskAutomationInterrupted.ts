import { basename, dirname } from 'node:path';
import { tmpdir } from 'node:os';
import { NewsroomDatabase } from '../../../src/server/db';
import { drainTaskAutomation, taskAutomationReceiptPrefix } from '../../../src/server/taskAutomationRuntimeWorker';

const [dir, schema, identity, job] = process.argv.slice(2);
if (process.env.NODE_ENV !== 'test' || dirname(dir) !== tmpdir() || !basename(dir).startsWith('nrcs-test-') ||
    !/^(sqlite|madar_test_[a-f0-9]{12})$/.test(schema) || !identity || !/^[a-f0-9]{64}$/.test(job)) {
  throw Error('Expected the isolated automation fixture');
}
const db = new NewsroomDatabase(dir, schema === 'sqlite' ? undefined : { engine: 'postgresql', schema },
  schema === 'sqlite' ? undefined : process.env.POSTGRES_TEST_URL, identity);
const save = db.setMeta.bind(db);
db.setMeta = (key, value) => {
  if (key === taskAutomationReceiptPrefix + job && JSON.parse(value).result === 'completed') {
    const tentative = db.listCollection('notifications').filter(row => row.id.startsWith('task-rule-'));
    // Exit in the middle of the real transaction, only once both intended effects have been written.
    if (tentative.length === 2 && tentative.every(row => row.d.inAppOnly === true)) process.exit(86);
  }
  save(key, value);
};
drainTaskAutomation(db);
db.close();
throw Error('Expected to stop before the delivery receipt was committed');
