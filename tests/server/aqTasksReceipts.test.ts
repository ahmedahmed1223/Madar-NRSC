import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import Database from 'better-sqlite3';
import { test } from 'vitest';
import { PATH } from '../../src/server/aqTasksPhase1';
import { type AqReceiptStore, receiveAqBatch } from '../../src/server/aqTasksReceipts';

const timestamp = '2026-12-08T12:15:00Z';
const now = Date.parse(timestamp);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const policy = { publicKey, keyId: 'test-key', enabled: true, connectionId: 'ist-test', origin: 'https://aq.test' };
const batchId = (number: number) => 'aqb_01M9AS87D034KV5Q631FBFAXY' + number;
const item = { itemId: 'aqi_montage_task_demo', title: 'تجربة', kind: 'montage_task', occurredAt: timestamp,
  employee: { aqUserId: 57 }, department: { aqId: 3 }, link: policy.origin + '/?open=task:1',
  metrics: { plannedSec: 0, actualSec: 8, delaySec: 2 } };
function request(number: number, items: unknown[] = [item], time = timestamp) {
  const body = Buffer.from(JSON.stringify({ contract: 'aq-madar/v1', batchId: batchId(number), sentAt: timestamp, items }));
  const hash = createHash('sha256').update(body).digest('hex');
  const signed = ['aq-madar/v1', policy.keyId, 'POST', PATH, time, hash].join('\n');
  return { method: 'POST', target: PATH, body, keyId: policy.keyId, timestamp: time,
    signature: sign(null, Buffer.from(signed), privateKey).toString('base64url') };
}
function fixture() {
  const db = new Database(':memory:');
  db.exec(`CREATE TABLE receipts (connection TEXT, id TEXT, value TEXT, PRIMARY KEY(connection,id));
    CREATE TABLE achievements (connection TEXT, id TEXT, digest TEXT, employee TEXT, PRIMARY KEY(connection,id));
    CREATE TABLE links (connection TEXT, id INTEGER, employee TEXT, PRIMARY KEY(connection,id));`);
  let opened = 0;
  let breakReceipt = false;
  const store: AqReceiptStore = {
    transact(connection, process) {
      opened++;
      return db.transaction(() => process({
        getReceipt: id => {
          const row = db.prepare('SELECT value FROM receipts WHERE connection=? AND id=?').get(connection, id) as {value: string} | undefined;
          return row && JSON.parse(row.value);
        },
        getItemDigest: id => (db.prepare('SELECT digest FROM achievements WHERE connection=? AND id=?')
          .get(connection, id) as {digest: string} | undefined)?.digest,
        resolveEmployee: id => (db.prepare('SELECT employee FROM links WHERE connection=? AND id=?')
          .get(connection, id) as {employee: string} | undefined)?.employee,
        insertItem: (achievement, fingerprint, employee) => {
          db.prepare('INSERT INTO achievements VALUES(?,?,?,?)').run(connection, achievement.itemId, fingerprint, employee);
        },
        insertReceipt: (id, record) => {
          if (breakReceipt) throw new Error('receipt store unavailable');
          db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(connection, id, JSON.stringify(record));
        },
      })).immediate();
    },
  };
  return {
    store, db, breakReceipt: () => { breakReceipt = true; },
    link: (connection = policy.connectionId) => db.prepare('INSERT INTO links VALUES(?,?,?)').run(connection, 57, 'employee-1'),
    rows: (table: 'achievements' | 'receipts') => db.prepare(`SELECT id FROM ${table}`).all(), opened: () => opened,
  };
}
test('an acknowledged or lost-response retry returns the original receipt; a changed batch ID payload conflicts', () => {
  const f = fixture();
  f.link();
  const first = receiveAqBatch(request(1), policy, f.store, now);
  assert.equal(first.accepted, 1);
  const later = '2026-12-09T12:15:00Z';
  assert.deepEqual(receiveAqBatch(request(1, [item], later), policy, f.store, Date.parse(later)), first);
  assert.throws(() => receiveAqBatch(request(1, [{...item, title: 'changed'}]), policy, f.store, now), {code: 'batch_conflict'});
  assert.equal(f.rows('achievements').length, 1);
  assert.equal(f.rows('receipts').length, 1);
});
test('unmatched employee is retried only in a new batch; duplicates and changed items are distinguished', () => {
  const f = fixture();
  f.link('unrelated-connection');
  const old = receiveAqBatch(request(1), policy, f.store, now);
  assert.equal(old.rejected[0].code, 'unknown_employee');
  f.link();
  assert.deepEqual(receiveAqBatch(request(1), policy, f.store, now), old);
  const result = receiveAqBatch(request(2, [item, {...item, metrics: {actualSec: 8, delaySec: 2, plannedSec: 0}}, {...item, title: 'changed'}]), policy, f.store, now);
  assert.deepEqual([result.accepted, result.duplicate, ...result.rejected.map(entry => entry.code)], [1, 1, 'item_conflict']);
  assert.equal(f.rows('achievements').length, 1);
  assert.equal(f.rows('receipts').length, 2);
});
test('a failed receipt rolls back inserted achievements; invalid signatures never start a transaction', () => {
  const f = fixture();
  f.link();
  assert.throws(() => receiveAqBatch({...request(1), signature: ''}, policy, f.store, now), {code: 'unauthorized'});
  assert.equal(f.opened(), 0);
  f.breakReceipt();
  assert.throws(() => receiveAqBatch(request(1), policy, f.store, now), /receipt store unavailable/);
  assert.equal(f.rows('receipts').length, 0);
  assert.equal(f.rows('achievements').length, 0);
});
