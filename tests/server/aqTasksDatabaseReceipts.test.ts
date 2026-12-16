import { createHash, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Worker } from 'node:worker_threads';
import { buildSync } from 'esbuild';
import { expect, it } from 'vitest';
import { PATH } from '../../src/server/aqTasksPhase1';
import { aqReceiptSummary, createAqDatabaseReceiptStore } from '../../src/server/aqTasksDatabaseReceipts';
import { receiveAqBatch } from '../../src/server/aqTasksReceipts';
import { NewsroomDatabase } from '../../src/server/db';
import { PostgresDatabase } from '../../src/server/postgres/driver';

const time = '2026-12-08T12:15:00Z';
const now = Date.parse(time);
const keys = generateKeyPairSync('ed25519');
const policy = { publicKey: keys.publicKey, keyId: 'aq-proof-key', enabled: true, connectionId: 'ist-fixture-A', origin: 'https://aq.test' };
const item = { itemId: 'aqi_montage_task_fixture', kind: 'montage_task', occurredAt: time, employee: { aqUserId: 57 },
  department: { aqId: 73 }, title: 'عنوان تدريبي', link: policy.origin + '/?open=ep:1',
  metrics: { plannedSec: 0, actualSec: 8, delaySec: 2 } };
const batchId = (number: number) => 'aqb_01M9AS87D034KV5Q631FBFAXY' + number;
function request(number: number, items: unknown[] = [item], timestamp = time) {
  const body = Buffer.from(JSON.stringify({ contract: 'aq-madar/v1', batchId: batchId(number), sentAt: time, items }));
  const hash = createHash('sha256').update(body).digest('hex');
  const signed = ['aq-madar/v1', policy.keyId, 'POST', PATH, timestamp, hash].join('\n');
  return { method: 'POST', target: PATH, body, keyId: policy.keyId, timestamp,
    signature: sign(null, Buffer.from(signed), keys.privateKey).toString('base64url') };
}
function dbFixture() {
  const dir = mkdtempSync(join(tmpdir(), 'madar-aq-store-proof-'));
  let db = new NewsroomDatabase(dir);
  const reset = () => { db.close(); db = new NewsroomDatabase(dir); return db; };
  const finish = () => { db.close(); rmSync(dir, { force: true, recursive: true }); };
  seedScope(db);
  return { db, dir, reset, finish };
}
function seedScope(db: NewsroomDatabase) {
  db.writeRow('settings', 'singleton', { stations: [{ id: 'ist-fixture', name: 'إسطنبول تدريب' } , { id: 'elsewhere', name: 'جهة أخرى' }] }, 0, null);
  db.writeRow('users', 'employee-a', { id: 'employee-a', fullName: 'ألف', isActive: true, stationId: 'ist-fixture' }, 0, null);
  db.writeRow('users', 'employee-b', { id: 'employee-b', fullName: 'باء', isActive: true, stationId: 'elsewhere' }, 0, null);
}
const make = (db: NewsroomDatabase, confirmed: ReadonlyMap<number, string>, connectionId: string = policy.connectionId) =>
  createAqDatabaseReceiptStore(db, { connectionId, stationId: 'ist-fixture', resolveConfirmedEmployee: id => confirmed.get(id) });

it('reports nine matches against ten agreed training IDs and never credits a rejected employee on replay', () => {
  const fixture = dbFixture();
  const { db } = fixture;
  try {
    const agreedRoster = Array.from({ length: 10 }, (_, i) => i + 57);
    for (const id of agreedRoster.slice(0, 9)) {
      db.writeRow('users', 'e-' + id, { id: 'e-' + id, isActive: true, stationId: 'ist-fixture' }, 0, null);
    }
    const store = createAqDatabaseReceiptStore(db, { agreedRoster, connectionId: policy.connectionId, stationId: 'ist-fixture',
      resolveConfirmedEmployee: id => 'e-' + id });
    const unknown = { ...item, itemId: 'aqi_montage_task_missing', employee: { aqUserId: 66 } };
    const payload = request(5, [item, unknown]);
    const receipt = receiveAqBatch(payload, policy, store, now);
    expect(receiveAqBatch(payload, policy, store, now)).toEqual(receipt);
    expect(aqReceiptSummary(db, policy.connectionId, 'ist-fixture')).toMatchObject({
      latest: { accepted: 1, rejected: 1, coverage: { matched: 9, total: 10, reached: true, remaining: [66] } }, unmatched: [66],
    });
    expect(db.listMetadataWithPrefix('aq-tasks.phase1.').filter(row => row.key.includes('.item.'))).toHaveLength(1);
    expect(db.listCollection('workLogEntries')).toHaveLength(0);
  } finally { fixture.finish(); }
});

it('persists accepted/duplicate/rejected receipts across a reopened Madar SQLite database with connection and authenticated employee scope', () => {
  const fixture = dbFixture();
  const { db } = fixture;
  const mappings = new Map([[57, 'employee-a'], [58, 'employee-b']]);
  const unknown = { ...item, itemId: 'aqi_montage_task_pending', employee: { aqUserId: 58 }, title: 'عنوان معلّق محمي' };
  const invalid = { ...item, itemId: 'aqi_montage_task_invalid', metrics: { actualSec: 0 }, title: 'عنوان مرفوض محمي' };
  const phase1 = db.listCollection('workLogEntries');
  try {
    expect(() => receiveAqBatch({ ...request(1), signature: 'x' }, policy, make(db, mappings), now)).toThrow('unauthorized');
    expect(db.listMetadataWithPrefix('aq-tasks.phase1.')).toEqual([]);
    const original = request(1, [item, unknown, invalid]);
    const receipt = receiveAqBatch(original, policy, make(db, mappings), now);
    expect(receipt).toMatchObject({ accepted: 1, duplicates: 0, rejected: [
      { itemId: unknown.itemId, reason: 'unknown_employee' }, { itemId: invalid.itemId, reason: 'invalid_metrics' },
    ] });
    const beforeMapping = db.listMetadataWithPrefix('aq-tasks.phase1.');
    expect(aqReceiptSummary(db, policy.connectionId, 'ist-fixture')).toMatchObject({
      latest: { accepted: 1, rejected: 2, duplicates: 0 }, unmatched: [58],
    });
    expect(aqReceiptSummary(db, policy.connectionId, 'elsewhere')).toBeUndefined();
    expect(JSON.parse(beforeMapping.find(row => row.key.includes('.pending.'))!.value))
      .toEqual({ aqUserId: 58, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(beforeMapping.map(row => row.value).join('\n')).not.toContain(unknown.title);
    const reopened = fixture.reset();
    const store = make(reopened, mappings);
    expect(receiveAqBatch(request(1, [item, unknown, invalid], '2026-12-08T12:16:00Z'), policy, store, now)).toEqual(receipt);
    expect(() => receiveAqBatch(request(1, [item]), policy, store, now)).toThrow('batch_conflict');
    const wronglyRebound = createAqDatabaseReceiptStore(reopened, { connectionId: policy.connectionId,
      stationId: 'elsewhere', resolveConfirmedEmployee: id => mappings.get(id) });
    expect(() => receiveAqBatch(original, policy, wronglyRebound, now)).toThrow('aq_invalid_storage_scope');
    expect(receiveAqBatch(request(2, [item]), policy, store, now))
      .toMatchObject({ accepted: 0, duplicates: 1, rejected: [] });
    expect(receiveAqBatch(request(9, [{ ...item, title: 'رفض تغيير إنجاز مثبت' }]), policy, store, now))
      .toMatchObject({ accepted: 0, duplicates: 0, rejected: [{ itemId: item.itemId, reason: 'item_conflict' }] });

    const alternate = { ...policy, connectionId: 'ist-fixture-B' };
    expect(() => receiveAqBatch(request(1), alternate, store, now)).toThrow();
    expect(receiveAqBatch(request(1), alternate, make(reopened, mappings, alternate.connectionId), now)).toMatchObject({ accepted: 1 });
    const unlinked = reopened.getRow('users', 'employee-b')!;
    reopened.writeRow('users', unlinked.id, { ...unlinked.d, stationId: 'ist-fixture' }, unlinked.p, null);
    expect(receiveAqBatch(original, policy, store, now)).toEqual(receipt);
    expect(receiveAqBatch(request(8, [{ ...unknown, title: 'تعديل قبل تأكيد الربط' }]), policy, store, now))
      .toMatchObject({ accepted: 0, rejected: [{ itemId: unknown.itemId, reason: 'item_conflict' }] });
    expect(receiveAqBatch(request(3, [unknown]), policy, store, now)).toMatchObject({ accepted: 1, duplicates: 0 });
    const rows = reopened.listMetadataWithPrefix('aq-tasks.phase1.');
    expect(aqReceiptSummary(reopened, policy.connectionId, 'ist-fixture')?.unmatched).toEqual([]);
    const data = rows.map(row => row.value).join('\n');
    expect(rows.filter(row => row.key.includes('.item.'))).toHaveLength(3);
    expect(data).toContain('employee-a');
    expect(data).toContain('employee-b');
    expect(data).not.toContain(invalid.title);
    expect(reopened.listCollection('workLogEntries')).toEqual(phase1);
  } finally { fixture.finish(); }
});

it('refuses nested writes that could expose a pre-commit receipt', () => {
  const fixture = dbFixture();
  try {
    const { db } = fixture;
    const store = make(db, new Map([[57, 'employee-a']]));
    db.transaction(() => {
      expect(() => receiveAqBatch(request(5), policy, store, now)).toThrow('aq_receipt_requires_outer_transaction');
    });
    expect(db.listMetadataWithPrefix('aq-tasks.phase1.')).toEqual([]);
  } finally { fixture.finish(); }
});

it('rolls back a late receipt write failure including accepted item and pending reconciliation metadata', () => {
  const fixture = dbFixture();
  const { db } = fixture;
  try {
    const store = make(db, new Map([[57, 'employee-a']]));
    const unknown = { ...item, itemId: 'aqi_montage_task_unknown', employee: { aqUserId: 99 } };
    const set = db.setMeta.bind(db);
    db.setMeta = (key, value) => { if (key.includes('.receipt.')) throw new Error('fixture write failure'); set(key, value); };
    expect(() => receiveAqBatch(request(4, [item, unknown]), policy, store, now)).toThrow('fixture write failure');
    expect(db.listMetadataWithPrefix('aq-tasks.phase1.')).toEqual([]);
    db.setMeta = set;
    expect(receiveAqBatch(request(4, [item, unknown]), policy, store, now))
      .toMatchObject({ accepted: 1, rejected: [{ itemId: unknown.itemId, reason: 'unknown_employee' }] });
  } finally { fixture.finish(); }
});

it('serializes the same batch across two independent SQLite writer connections', async () => {
  const fixture = dbFixture();
  const workers: Worker[] = [];
  try {
    const source = buildSync({
      stdin: { resolveDir: process.cwd(), contents: `
        const { parentPort, workerData } = require('node:worker_threads');
        const { createPublicKey } = require('node:crypto');
        const { createAqDatabaseReceiptStore } = require('./src/server/aqTasksDatabaseReceipts');
        const { receiveAqBatch } = require('./src/server/aqTasksReceipts');
        const { NewsroomDatabase } = require('./src/server/db');
        const db = new NewsroomDatabase(workerData.dir);
        const policy = { ...workerData.policy, publicKey: createPublicKey(workerData.publicKey) };
        const incoming = { ...workerData.request, body: Buffer.from(workerData.request.body) };
        const scope = { connectionId: policy.connectionId, stationId: 'ist-fixture', resolveConfirmedEmployee: () => 'employee-a' };
        const store = createAqDatabaseReceiptStore(db, scope);
        parentPort.once('message', () => {
          try {
            const delayedStore = { transact: (connection, process) => store.transact(connection, transaction => {
              // Keep the per-connection DB lock long enough for the other writer to contend.
              Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100);
              return process(transaction);
            }) };
            parentPort.postMessage({ receipt: receiveAqBatch(incoming, policy, delayedStore, workerData.now) });
          } finally { db.close(); }
        });
        parentPort.postMessage({ ready: true });
      ` },
      bundle: true, write: false, packages: 'external', platform: 'node', format: 'cjs', logLevel: 'silent',
    }).outputFiles[0].text;
    const { publicKey, ...trustedPolicy } = policy;
    let ready = 0;
    const results = [0, 1].map(() => new Promise<ReturnType<typeof receiveAqBatch>>((resolve, reject) => {
      const worker = new Worker(source, { eval: true, workerData: {
        dir: fixture.dir, policy: trustedPolicy, request: request(6), now,
        publicKey: publicKey.export({ format: 'pem', type: 'spki' }),
      } });
      workers.push(worker);
      worker.on('error', reject);
      worker.on('exit', code => { if (code !== 0) reject(new Error('AQ SQLite fixture worker stopped')); });
      worker.on('message', value => {
        if (value.receipt) resolve(value.receipt);
        if (value.ready && ++ready === 2) workers.forEach(item => item.postMessage('start'));
      });
    }));
    const [first, second] = await Promise.all(results);
    expect(first).toMatchObject({ accepted: 1, duplicates: 0 });
    expect(second).toEqual(first);
    const entries = fixture.db.listMetadataWithPrefix('aq-tasks.phase1.');
    expect(entries.filter(row => row.key.includes('.item.'))).toHaveLength(1);
    expect(entries.filter(row => row.key.includes('.receipt.'))).toHaveLength(1);
  } finally {
    await Promise.all(workers.map(worker => worker.terminate()));
    fixture.finish();
  }
});

const postgresUrl = process.env.POSTGRES_TEST_URL;
// The existing Database compatibility workflow supplies its isolated Postgres service URL.
it.skipIf(!postgresUrl)('persists the AQ connection lock and receipt on native PostgreSQL, rolling back a failed first commit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'madar-aq-native-pg-'));
  const schema = 'qa_aq_store_' + randomBytes(6).toString('hex');
  const target = { engine: 'postgresql', schema } as const;
  const digest = (id: string) => createHash('sha256').update(id).digest('hex');
  const namespace = 'aq-tasks.phase1.' + digest(policy.connectionId);
  const lock = namespace + '.lock';
  const storedItem = namespace + '.item.' + digest(item.itemId);
  const pending = { ...item, itemId: 'aqi_montage_task_native_pending', employee: { aqUserId: 999 }, title: 'مادة معلّقة' };
  const storedPending = namespace + '.pending.' + digest(pending.itemId);
  const storedReceipt = namespace + '.receipt.' + digest(batchId(7));
  const mappings = new Map([[57, 'employee-a'], [999, 'employee-b']]);
  const incoming = request(7, [item, pending]);
  let db: NewsroomDatabase | undefined;
  try {
    const existing = db = new NewsroomDatabase(dir, target, postgresUrl!);
    expect(existing.engine).toBe('postgresql');
    seedScope(existing);
    const beforeSample = existing.currentRev();
    const originalSet = existing.setMeta.bind(existing);
    existing.setMeta = (key, value) => {
      if (key === storedReceipt) throw new Error('fixture stops before native receipt write');
      originalSet(key, value);
    };
    expect(() => receiveAqBatch(incoming, policy, make(existing, mappings), now))
      .toThrow('fixture stops before native receipt write');
    // All four exact keys, including the initial lock insertion, roll back together.
    expect([lock, storedItem, storedPending, storedReceipt].map(key => existing.getMeta(key))).toEqual([null, null, null, null]);
    existing.setMeta = originalSet;
    const accepted = receiveAqBatch(incoming, policy, make(existing, mappings), now);
    expect(accepted).toMatchObject({ accepted: 1, duplicates: 0, rejected: [{ itemId: pending.itemId, reason: 'unknown_employee' }] });
    expect(existing.getMeta(lock)).toBe('ist-fixture');
    const itemRow = existing.getMeta(storedItem);
    const receiptRow = existing.getMeta(storedReceipt);
    expect(itemRow).toBeTruthy();
    expect(receiptRow).toBeTruthy();
    expect(JSON.parse(itemRow!)).toMatchObject({ employeeId: 'employee-a', stationId: 'ist-fixture' });
    expect(JSON.parse(existing.getMeta(storedPending)!))
      .toEqual({ aqUserId: 999, fingerprint: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(existing.currentRev()).toBe(beforeSample);
    const dbId = existing.dbId;
    existing.close();
    db = undefined;

    const restarted = db = new NewsroomDatabase(dir, target, postgresUrl!, dbId);
    expect(restarted.engine).toBe('postgresql');
    expect(restarted.getMeta(lock)).toBe('ist-fixture');
    const rebound = createAqDatabaseReceiptStore(restarted, { connectionId: policy.connectionId, stationId: 'elsewhere',
      resolveConfirmedEmployee: id => mappings.get(id) });
    expect(() => receiveAqBatch(incoming, policy, rebound, now)).toThrow('aq_invalid_storage_scope');
    expect(receiveAqBatch(incoming, policy, make(restarted, mappings), now)).toEqual(accepted);
    expect(restarted.getMeta(storedItem)).toBe(itemRow);
    expect(restarted.getMeta(storedReceipt)).toBe(receiptRow);
    expect(restarted.currentRev()).toBe(beforeSample);
  } finally {
    db?.close();
    try {
      const cleanup = new PostgresDatabase(postgresUrl!, { schema, acquireAppLock: false });
      try { cleanup.query('DROP SCHEMA IF EXISTS "' + schema + '" CASCADE'); }
      finally { cleanup.close(); }
    } finally { rmSync(dir, { force: true, recursive: true }); }
  }
}, 30_000);
