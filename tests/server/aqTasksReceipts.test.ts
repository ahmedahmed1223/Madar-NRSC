import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'vitest';
import { PATH } from '../../src/server/aqTasksPhase1';
import { type AqReceiptStore, receiveAqBatch } from '../../src/server/aqTasksReceipts';

const timestamp = '2026-12-08T12:15:00Z';
const now = Date.parse(timestamp);
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
const policy = { publicKey, keyId: 'test-key', enabled: true, connectionId: 'ist-test', origin: 'https://aq.test' };
const batchId = (number: number) => 'aqb_01M9AS87D034KV5Q631FBFAXY' + number;
const item = { itemId: 'aqi_montage_task_demo', title: 'تجربة', kind: 'montage_task', occurredAt: timestamp,
  employee: { aqUserId: 57 }, department: { aqId: 3 }, link: policy.origin + '/?open=ep:1',
  metrics: { plannedSec: 0, actualSec: 8, delaySec: 2 } };
function request(number: number, items: unknown[] = [item], time = timestamp) {
  const body = Buffer.from(JSON.stringify({ contract: 'aq-madar/v1', batchId: batchId(number), sentAt: timestamp, items }));
  const hash = createHash('sha256').update(body).digest('hex');
  const signed = ['aq-madar/v1', policy.keyId, 'POST', PATH, time, hash].join('\n');
  return { method: 'POST', target: PATH, body, keyId: policy.keyId, timestamp: time,
    signature: sign(null, Buffer.from(signed), privateKey).toString('base64url') };
}
function fixture(path = ':memory:') {
  const db = new Database(path);
  db.exec(`CREATE TABLE IF NOT EXISTS receipts (connection TEXT, id TEXT, value TEXT, PRIMARY KEY(connection,id));
    CREATE TABLE IF NOT EXISTS achievements (connection TEXT, id TEXT, digest TEXT, employee TEXT, PRIMARY KEY(connection,id));
    CREATE TABLE IF NOT EXISTS links (connection TEXT, id INTEGER, employee TEXT, PRIMARY KEY(connection,id));
    CREATE TABLE IF NOT EXISTS pending (connection TEXT, id TEXT, aqUserId INTEGER, fingerprint TEXT, PRIMARY KEY(connection,id));`);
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
        getPending: id => db.prepare('SELECT aqUserId, fingerprint FROM pending WHERE connection=? AND id=?').get(connection, id) as {aqUserId: number; fingerprint: string} | undefined,
        insertPending: (id, employeeId, fingerprint) => {
          db.prepare('INSERT INTO pending VALUES(?,?,?,?)').run(connection, id, employeeId, fingerprint);
        },
        clearPending: id => {
          db.prepare('DELETE FROM pending WHERE connection=? AND id=?').run(connection, id);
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
    link: (connection = policy.connectionId, id = 57) => db.prepare('INSERT INTO links VALUES(?,?,?)').run(connection, id, 'employee-' + id),
    rows: (table: 'achievements' | 'receipts' | 'pending') => db.prepare(`SELECT id FROM ${table}`).all(), opened: () => opened,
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
  assert.equal(old.rejected[0].reason, 'unknown_employee');
  f.link();
  assert.deepEqual(receiveAqBatch(request(1), policy, f.store, now), old);
  const result = receiveAqBatch(request(2), policy, f.store, now);
  assert.equal(result.accepted, 1);
  const repeated = receiveAqBatch(request(3, [{...item, metrics: {actualSec: 8, delaySec: 2, plannedSec: 0}}]), policy, f.store, now);
  assert.equal(repeated.duplicates, 1);
  const conflict = receiveAqBatch(request(4, [{...item, title: 'changed'}]), policy, f.store, now);
  assert.deepEqual(conflict.rejected, [{ itemId: item.itemId, reason: 'item_conflict' }]);
  assert.equal(f.rows('achievements').length, 1);
  assert.equal(f.rows('receipts').length, 4);
});
test('a failed receipt rolls back inserted achievements; invalid signatures never start a transaction', () => {
  const f = fixture();
  f.link();
  assert.throws(() => receiveAqBatch({...request(1), signature: ''}, policy, f.store, now), {code: 'unauthorized'});
  assert.equal(f.opened(), 0);
  f.breakReceipt();
  assert.throws(() => receiveAqBatch(request(1, [item, {...item, itemId: 'aqi_montage_task_pending', employee: {aqUserId: 64}}]), policy, f.store, now), /receipt store unavailable/);
  assert.equal(f.rows('pending').length, 0);
  assert.equal(f.rows('receipts').length, 0);
  assert.equal(f.rows('achievements').length, 0);
});

test('waiting-for-link survives database reopen and replay; only B is credited after mapping and a fresh batch', () => {
  const tmp = mkdtempSync(join(tmpdir(), 'aq-reconcile-'));
  const path = join(tmp, 'work.sqlite');
  const b = {...item, itemId: 'aqi_montage_task_b', employee: {aqUserId: 64}};
  const f = fixture(path);
  try {
    f.link();
    const first = receiveAqBatch(request(1, [item, b]), policy, f.store, now);
    assert.deepEqual(f.rows('pending'), [{id: b.itemId}]);
    assert.deepEqual(f.rows('achievements'), [{id: item.itemId}]);
    f.db.close();

    const reopened = fixture(path);
    try {
      assert.deepEqual(receiveAqBatch(request(1, [item, b]), policy, reopened.store, now), first);
      assert.deepEqual(fixturePending(reopened.db), [{id: b.itemId, aqUserId: 64}]);
      const stillPending = receiveAqBatch(request(2, [b]), policy, reopened.store, now);
      assert.equal(stillPending.rejected[0].reason, 'unknown_employee');
      assert.deepEqual(reopened.rows('pending'), [{id: b.itemId}]);
      const reassigned = receiveAqBatch(request(4, [{...b, employee: {aqUserId: 57}}]), policy, reopened.store, now);
      assert.equal(reassigned.rejected[0].reason, 'item_conflict');
      assert.deepEqual(fixturePending(reopened.db), [{id: b.itemId, aqUserId: 64}]);
      reopened.link(policy.connectionId, 64);
      const credited = receiveAqBatch(request(3, [b]), policy, reopened.store, now);
      assert.equal(credited.accepted, 1);
      assert.deepEqual(reopened.rows('pending'), []);
      assert.deepEqual(reopened.rows('achievements').map(row => (row as {id: string}).id).sort(), [b.itemId, item.itemId]);
      assert.deepEqual(receiveAqBatch(request(1, [item, b]), policy, reopened.store, now), first);
      assert.deepEqual(reopened.rows('pending'), []);
    } finally { reopened.db.close(); }
  } finally {
    if (f.db.open) f.db.close();
    rmSync(tmp, {recursive: true, force: true});
  }
});
function fixturePending(db: Database.Database) {
  return db.prepare('SELECT id, aqUserId FROM pending').all();
}

test('rejects only items with missing declared metrics and accepts a real zero', () => {
  const f = fixture();
  f.link();
  const result = receiveAqBatch(request(1, [
    {...item, metrics: {plannedSec: 0, actualSec: 8, delaySec: 0}},
    {...item, itemId: 'aqi_news_montage_ready_test', kind: 'news_montage_ready', link: policy.origin + '/?open=xl:17', metrics: {}},
    {...item, itemId: 'aqi_desk_item_written_test', kind: 'desk_item_written', link: policy.origin + '/?open=desk:17', metrics: {readSec: 40}},
  ]), policy, f.store, now);
  assert.deepEqual(result.rejected, [{itemId: 'aqi_news_montage_ready_test', reason: 'invalid_metrics'}, {itemId: 'aqi_desk_item_written_test', reason: 'invalid_metrics'}]);
  assert.equal(result.accepted, 1);
  assert.equal(f.rows('achievements').length, 1);
  assert.equal(f.rows('pending').length, 0);
});

test('speaks the exact AQ partner wire receipt and fails closed on an ambiguous item identity before writes', () => {
  const f = fixture();
  try {
    f.link();
    const a = { ...item, link: policy.origin + '/?open=ep:912' };
    const b = { ...item, itemId: 'aqi_desk_item_written_d41_20261208T101500Z', kind: 'desk_item_written',
      employee: { aqUserId: 999 }, link: policy.origin + '/?open=desk:17', metrics: { readSec: 4, videoSec: 0 } };
    const montage = { ...item, itemId: 'aqi_news_montage_ready_xl_17', kind: 'news_montage_ready',
      link: policy.origin + '/?open=xl:17', metrics: { videoSec: 1 } };
    assert.throws(() => receiveAqBatch(request(1, [a, { ...b, itemId: a.itemId }]), policy, f.store, now), { code: 'invalid_batch' });
    assert.throws(() => receiveAqBatch(request(1, [a, { ...b, itemId: null }]), policy, f.store, now), { code: 'invalid_batch' });
    assert.equal(f.opened(), 0);
    const first = receiveAqBatch(request(1, [a, b, montage]), policy, f.store, now);
    assert.deepEqual(first, { batchId: batchId(1), accepted: 2, duplicates: 0,
      rejected: [{ itemId: b.itemId, reason: 'unknown_employee' }] });
    assert.deepEqual(receiveAqBatch(request(1, [a, b, montage]), policy, f.store, now), first);
    const wrong = { ...b, link: policy.origin + '/?open=xl:17' };
    assert.deepEqual(receiveAqBatch(request(2, [a, wrong]), policy, f.store, now), {
      batchId: batchId(2), accepted: 0, duplicates: 1, rejected: [{ itemId: b.itemId, reason: 'invalid_item' }],
    });
  } finally { f.db.close(); }
});

test('projects an already persisted pre-adapter receipt only for its exact original bytes', () => {
  const f = fixture();
  try {
    const oldItem = { ...item, link: policy.origin + '/?open=task:89' };
    const input = request(1, [oldItem]);
    f.db.prepare('INSERT INTO receipts VALUES(?,?,?)').run(policy.connectionId, batchId(1), JSON.stringify({
      fingerprint: createHash('sha256').update(input.body).digest('hex'),
      receipt: { batchId: batchId(1), accepted: 0, duplicate: 0, rejected: [{ index: 0, code: 'unknown_employee' }] },
    }));
    assert.deepEqual(receiveAqBatch(input, policy, f.store, now), {
      batchId: batchId(1), accepted: 0, duplicates: 0, rejected: [{ itemId: oldItem.itemId, reason: 'unknown_employee' }],
    });
    assert.throws(() => receiveAqBatch(request(1), policy, f.store, now), { code: 'batch_conflict' });
    assert.equal(f.rows('achievements').length, 0);
  } finally { f.db.close(); }
});
