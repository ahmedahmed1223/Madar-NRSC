import { createHash, randomBytes } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { expect, it } from 'vitest';
import { createApp } from '../../src/server/app';
import { createFullBackup, verifyBackupBundle } from '../../src/server/backupDelivery';
import { rehearseBackup } from '../../src/server/databaseRecovery';
import { NewsroomDatabase } from '../../src/server/db';
import { SYNC_RECEIPT_PREFIX } from '../../src/server/syncReceipts';
import { createTestServer, loginAgent } from '../helpers';
import { mp4Fixture } from '../uploadFixtures';

it('restores an open task, roles, file and save receipt into an empty second store without replaying the save or deferred push', async () => {
  const source = await createTestServer({ WIRE_POLL_MINUTES: '0', NOTIFY_DELIVERY_SECONDS: '0', STORAGE_SYNC_SECONDS: '0' });
  const targetDir = path.join(source.dir, 'empty-store');
  const web = { 'X-NRCS-Client': 'web' };
  const { db } = source;
  let target: NewsroomDatabase | undefined;
  try {
    const actor = await loginAgent(source.app, 'admin@akhbar.tv');
    const id = 'qa-open-task';
    const operation = { c: 'tasks', op: 'upsert', id, baseV: 0, requestId: randomBytes(16).toString('hex'),
      d: { id, status: 'TODO', priority: 'NORMAL', departmentId: 'newsroom', stationId: 'gaza', title: 'تدقيق المادة' } };
    const save = async (agent: typeof actor) => (await agent.post('/api/v1/data/sync').set(web)
      .send({ ops: [operation] }).expect(200)).body.results[0];
    expect(await save(actor)).toMatchObject({ ok: true, row: { v: 1 } });
    const receipt = db.listMetadataWithPrefix(SYNC_RECEIPT_PREFIX);
    expect(receipt).toHaveLength(1);
    const bytes = mp4Fixture('مادة تدريبية');
    await actor.post('/api/v1/media/upload').set(web).type('video/mp4').set('X-File-Name', 'test.mp4')
      .send(bytes).expect(201);
    db.deferQuietPush('usr-3', 'old-notice', '2099-01-01T00:00:00.000Z');
    const snapshot = (store: NewsroomDatabase) => ({
      tasks: store.countCollection('tasks'), users: store.countCollection('users'), task: store.getRow('tasks', id),
      roles: store.listCollection('roles').map(row => row.d).sort((a, b) => a.id.localeCompare(b.id)),
      receipts: store.listMetadataWithPrefix(SYNC_RECEIPT_PREFIX),
    });
    const before = snapshot(db);
    const revision = db.currentRev();
    const point = Date.now();
    const { file, uploads, filesKeptElsewhere } = await createFullBackup(db, { backupRetention: 2 });
    expect([uploads, filesKeptElsewhere]).toEqual([1, 0]);
    const bundle = path.join(db.backupsDir, file.fileName + '.bundle');
    expect(await verifyBackupBundle(bundle)).toMatchObject({ valid: true, filesChecked: 2 });
    const rehearsal = await rehearseBackup(db, file.fileName, path.join(source.dir, 'rehearsals'));
    expect(rehearsal.compatible).toBe(true);
    expect(db.currentRev()).toBe(revision);
    expect(snapshot(db)).toEqual(before);
    expect(db.pendingQuietPushUsers(new Date().toISOString())).toEqual(['usr-3']);
    db.writeRow('news', 'after-copy', { id: 'after-copy', title: 'بعد النسخة' }, 0, null);
    const schema = 'madar_empty_' + randomBytes(6).toString('hex');
    target = db.engine === 'postgresql'
      ? new NewsroomDatabase(targetDir, { engine: 'postgresql', schema }, process.env.POSTGRES_TEST_URL)
      : new NewsroomDatabase(targetDir);
    expect(target.countCollection('users')).toBe(0);
    expect(target.countCollection('tasks')).toBe(0);
    const start = performance.now();
    await fs.copyFile(path.join(bundle, 'newsroom.sqlite'), path.join(target.backupsDir, file.fileName));
    await fs.cp(path.join(bundle, 'uploads'), path.join(targetDir, 'uploads'), { recursive: true });
    await target.restoreBackup(file.fileName, 2, rehearsal.sha256);
    const restoreMs = Math.round(performance.now() - start);
    expect(snapshot(target)).toEqual(before);
    expect(target.getRow('tasks', id)?.d.status).toBe('TODO');
    expect(target.getRow('news', 'after-copy')).toBeNull();
    expect(db.getRow('news', 'after-copy')).not.toBeNull();
    expect(target.pendingQuietPushUsers(new Date().toISOString())).toEqual([]);
    expect(Number(target.getMeta('notify_delivery_rev'))).toBe(target.currentRev());
    const [name] = await fs.readdir(path.join(targetDir, 'uploads'));
    const hash = (value: Buffer) => createHash('sha256').update(value).digest('hex');
    expect(hash(await fs.readFile(path.join(targetDir, 'uploads', name)))).toBe(hash(bytes));
    const { app } = createApp(target, { ...source.config, dataDir: targetDir });
    await (await loginAgent(app, 'journalist@akhbar.tv')).get('/api/v1/db/backup-status').expect(403);
    const admin = await loginAgent(app, 'admin@akhbar.tv');
    const rev = target.currentRev();
    expect(await save(admin)).toMatchObject({ ok: true, row: { v: 1 } });
    expect(target.currentRev()).toBe(rev);
    expect(target.listMetadataWithPrefix(SYNC_RECEIPT_PREFIX)).toEqual(receipt);
    console.info('QA-OP-24', { engine: db.engine, restoreMs, lagMs: Date.parse(file.createdAt) - point,
      tasks: before.tasks, users: before.users, roles: before.roles.length, fileSha256: hash(bytes) });
  } finally {
    target?.close();
    source.close();
  }
}, 60_000);
