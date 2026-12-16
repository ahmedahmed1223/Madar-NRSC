import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import request from 'supertest';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { cleanupRehearsals, rehearseBackup } from '../../src/server/databaseRecovery';
import { deviceVersionStatus } from '../../src/shared/appUpdates';
import { searchArchive } from '../../src/server/archiveSearch';
import { MIGRATIONS } from '../../src/server/dbMigrations';
import { POSTGRES_SCHEMA_VERSION } from '../../src/server/postgres/schema';
import { checkBackupRead } from '../../src/server/storage';

let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server.close());

it('separates ten cloud metadata checks from database integrity and rehearses post-upgrade reconciliation', async () => {
  const db = server.db;
  expect(db.dbId).toBeTruthy();
  db.writeRow('news', 'before-upgrade', { title: 'قبل' }, 0, null);
  db.writeRow('news', 'deleted-after', { title: 'محذوف' }, 0, null);
  for (let i = 0; i < 10; i++) {
    const id = 'cloud-' + i;
    db.insertUpload({ id, storedName: id + '.jpg', originalName: id + '.jpg', mimeType: 'image/jpeg',
      sizeBytes: 100 + i, uploadedBy: 'usr-1', createdAt: new Date().toISOString(), localEvicted: true });
    db.queueCopy(id, 'dropbox', 'DONE', '/private-fixture/' + id);
  }
  const snapshot = await db.createBackup();
  expect(deviceVersionStatus('8.4.0', '8.5.0')).toBe('older');
  db.writeRow('news', 'after-upgrade', { title: 'بعد' }, 0, null);
  db.deleteRow('news', 'deleted-after', null);
  const revision = db.currentRev();
  const inspect = vi.fn(async (_db: unknown, item: { uploadId: string; bytes: number }) =>
    item.uploadId === 'cloud-3' ? 'missing' as const : checkBackupRead(item.bytes, async range => {
      expect(range).toBe('bytes=0-' + (item.bytes - 1));
      return new Response(new Uint8Array(item.bytes));
    }));
  const result = await rehearseBackup(db, snapshot.fileName, path.join(server.dir, 'rehearsals'), inspect);
  expect(inspect).toHaveBeenCalledTimes(10);
  expect(result).toMatchObject({ compatible: true, mediaVerified: false,
    mediaScope: { bundle: false, uploads: 10, externalOnly: 10, cloudReferences: 10 } });
  expect(result.mediaScope?.sample.filter(item => item.status === 'missing')).toEqual([
    { uploadId: 'cloud-3', target: 'dropbox', status: 'missing' },
  ]);
  expect(JSON.stringify(result)).not.toContain('/private-fixture/');
  expect(result.rollback?.affected).toContainEqual({ collection: 'news', count: 2, deleted: 1 });
  expect(result.rollback?.records).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: 'after-upgrade', beforeRev: undefined, deleted: false }),
    expect.objectContaining({ id: 'deleted-after', beforeRev: expect.any(Number), deleted: true }),
  ]));
  expect(db.currentRev()).toBe(revision);
  const after = db.getRow('news', 'after-upgrade')!.d;
  await db.restoreBackup(snapshot.fileName, 2, result.sha256);
  expect(deviceVersionStatus('8.5.0', '8.4.0')).toBe('ahead');
  expect(db.getRow('news', 'before-upgrade')?.d.title).toBe('قبل');
  expect(db.getRow('news', 'after-upgrade')).toBeFalsy();
  expect(db.getRow('news', 'deleted-after')?.d.title).toBe('محذوف');
  db.writeRow('news', 'after-upgrade', after, 0, null);
  db.deleteRow('news', 'deleted-after', null);
  expect(db.getRow('news', 'after-upgrade')?.d.title).toBe('بعد');
  expect(db.getRow('news', 'deleted-after')).toBeFalsy();
});

it('requires content and a valid bounded range even when metadata matches', async () => {
  expect(await checkBackupRead(10, async () => new Response('short'))).toBe('mismatch');
  expect(await checkBackupRead(100000, async () => new Response('ignored range'))).toBe('unverified');
  expect(await checkBackupRead(100000, async () => new Response(new Uint8Array(65536), {
    status: 206, headers: { 'content-range': 'bytes 0-65535/100000' },
  }))).toBe('available');
});

it('rehearses an isolated copy without changing live data or revision', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const snapshot = await server.db.createBackup();
  const liveRows = () => (server.db as any).db.prepare('SELECT collection,id,data,version,rev,deleted FROM entities ORDER BY collection,id').all();
  const before = liveRows();
  const revision = server.db.currentRev();
  const response = await admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName: snapshot.fileName });
  expect(response.status).toBe(200);
  expect(response.body.data.compatible).toBe(true);
  expect(response.body.data.sha256).toMatch(/^[a-f0-9]{64}$/);
  expect(response.body.data.counts.users).toBeGreaterThan(0);
  expect(JSON.stringify(response.body)).not.toContain(server.dir);
  expect(server.db.currentRev()).toBe(revision);
  expect(liveRows()).toEqual(before);
  expect((await admin.get('/api/v1/db/backup-status')).body.data.lastRehearsal).toEqual({ at: response.body.data.checkedAt, fileName: snapshot.fileName });
  expect(fs.readdirSync(path.join(server.dir, 'rehearsals'))).toEqual([]);
});

it('restores an unindexed 7.11.0 snapshot and can resolve pending actions without rewriting the backup', async () => {
  const linkUrl = '/bulletins/rehearsal?story=review';
  const notice = { id: 'pending-review', actionKind: 'story-review', linkUrl, isRead: false };
  server.db.writeRow('notifications', notice.id, notice, 1, null);
  const snapshot = await server.db.createBackup();
  const source = path.join(server.db.backupsDir, snapshot.fileName);
  const probe = new Database(source);
  try {
    probe.exec('DROP INDEX idx_notification_action_link');
    expect(probe.prepare('SELECT max(version) FROM schema_migrations').pluck().get()).toBe(23);
  } finally { probe.close(); }
  const original = fs.readFileSync(source);
  server.db.deleteRow('notifications', notice.id, null);
  await server.db.restoreBackup(snapshot.fileName);
  expect(server.db.openActionNotices(linkUrl).map(row => row.d)).toEqual([notice]);
  expect(fs.readFileSync(source)).toEqual(original);
});

it('rehearses and restores schema 5 while classifying old uploads', async () => {
  const id = 'legacy-attachment';
  server.db.insertUpload({
    id, storedName: 'example.png', originalName: 'example.png', mimeType: 'image/png',
    createdAt: new Date().toISOString(), sizeBytes: 1, uploadedBy: 'usr-3',
  });
  server.db.writeRow('messages', 'legacy-message', { id: 'legacy-message', attachments: [{ id }] }, 0, null);
  server.db.writeRow('news', 'legacy-index', { title: 'الأرشيف التجريبي', status: 'PUBLISHED' }, 0, null);
  server.db.writeRow('workLogEntries', 'legacy-work', { departmentId: 'editorial', templateId: 'legacy-form',
    values: { note: 'بيان محفوظ' } }, 0, null);
  const snapshot = await server.db.createBackup();
  const source = path.join(server.db.backupsDir, snapshot.fileName);
  const probe = new Database(source);
  try {
    probe.exec(`
      DROP TRIGGER work_log_field_insert;
      DROP TRIGGER work_log_field_update;
      DROP TRIGGER work_log_field_delete;
      DROP TABLE ai_usage_attempt_facts;
      DROP TABLE ai_usage_request_scopes;
      DROP TABLE work_log_field_index;
      DROP TABLE task_blocked_ledger;
      DROP TRIGGER work_reminders_tombstone;
      DROP TRIGGER work_reminders_delete;
      DROP TABLE work_reminders;
      DROP TABLE push_digest_queue;
      DROP INDEX idx_personal_tasks_owner;
      DROP INDEX idx_personal_tasks_reminder;
      DROP TRIGGER news_archive_entity_insert;
      DROP TRIGGER news_archive_entity_update;
      DROP TRIGGER news_archive_entity_delete;
      DROP TABLE news_archive_index;
      DROP TABLE news_archive_fts;
      DROP INDEX idx_news_archive_updated;
      DROP INDEX idx_news_scheduled;
      DROP INDEX idx_message_channel_timestamp;
      DROP INDEX idx_bookings_resource_window;
      DROP INDEX idx_entities_category_id;
      DROP INDEX idx_entities_source_id;
      DROP INDEX idx_entities_program_type_id;
      DROP INDEX idx_bulletin_story_context;
      DROP INDEX idx_notification_action_link;
      DROP INDEX idx_audit_target_activity;
      DROP INDEX idx_work_log_focus_field;
      DROP INDEX idx_entities_deleted_at;
      DROP INDEX idx_entities_status_station;
      DROP INDEX idx_entities_station;
      ALTER TABLE entities DROP COLUMN deleted_at;
      ALTER TABLE uploads DROP COLUMN remote_primary;
      ALTER TABLE uploads DROP COLUMN scope;
      DELETE FROM schema_migrations WHERE version >= 6;
    `);
  } finally {
    probe.close();
  }
  const original = fs.readFileSync(source);
  const historical = new Database(source, { readonly: true, fileMustExist: true });
  try {
    expect(historical.prepare("SELECT 1 FROM sqlite_master WHERE name = 'task_blocked_ledger'").get()).toBeUndefined();
  } finally { historical.close(); }
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const rehearsal = await admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName: snapshot.fileName });
  expect(rehearsal.status).toBe(200);
  expect(server.db.getUpload(id)?.scope).toBe('media');
  expect(fs.readFileSync(source)).toEqual(original);
  await server.db.restoreBackup(snapshot.fileName, 20, rehearsal.body.data.sha256);
  expect(server.db.getUpload(id)?.scope).toBe('chat');
  expect(server.db.getUpload(id)?.remotePrimary).toBeUndefined();
  expect(searchArchive(server.db, '2099-01-01T00:00:00.000Z', 'التجريبي', 10, 0).items.map(row => row.id)).toContain('legacy-index');
  expect(server.db.dueWorkReminders('2099-01-01T00:00:00.000Z')).toEqual([]);
  expect(server.db['db'].prepare('SELECT * FROM task_blocked_ledger').all()).toEqual([]);
  const indexed = server.db.listWorkLogEntriesWithField('editorial', 'legacy-form', 'note');
  expect(indexed.map(entry => [entry.id, entry.d.values.note, entry.v])).toEqual([['legacy-work', 'بيان محفوظ', 1]]);
  expect(server.db.isHealthy()).toBe(true);
  expect(fs.readFileSync(source)).toEqual(original);
});

it('upgrades a version 20 SQLite backup and preserves its blocked-task ledger without replaying push', async () => {
  const snapshot = await server.db.createBackup();
  const source = path.join(server.db.backupsDir, snapshot.fileName);
  const probe = new Database(source);
  try {
    probe.exec(`
      DROP TABLE ai_usage_attempt_facts;
      DROP TABLE ai_usage_request_scopes;
      DROP TABLE push_digest_queue;
      DROP INDEX idx_notification_action_link;
      DELETE FROM schema_migrations WHERE version >= 21;
      INSERT INTO task_blocked_ledger(version, task_id, task_version, station_id, actor_id, occurred_at)
      VALUES (9, 'known-task', 2, 'known-station', 'known-actor', '2026-12-08T00:00:00Z');
    `);
    expect(probe.prepare('SELECT max(version) AS version FROM schema_migrations').get()).toEqual({ version: 20 });
  } finally { probe.close(); }
  const original = fs.readFileSync(source);
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const rehearsal = await admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName: snapshot.fileName }).expect(200);
  await server.db.restoreBackup(snapshot.fileName, 20, rehearsal.body.data.sha256);
  const targetVersion = server.db.engine === 'postgresql' ? POSTGRES_SCHEMA_VERSION : MIGRATIONS.at(-1)!.version;
  expect(server.db['db'].prepare('SELECT max(version) AS version FROM schema_migrations').get()).toEqual({ version: targetVersion });
  expect(server.db['db'].prepare('SELECT occurred_at FROM ai_usage_attempt_facts').all()).toEqual([]);
  expect(server.db['db'].prepare('SELECT task_id FROM task_blocked_ledger').all()).toEqual([{ task_id: 'known-task' }]);
  expect(server.db.pendingQuietPushUsers('2026-12-08T01:00:00Z')).toEqual([]);
  server.db.deferQuietPush('known-actor', 'notice', '2026-12-09T00:00:00Z');
  expect(server.db.pendingQuietPushUsers('2026-12-08T01:00:00Z')).toEqual(['known-actor']);
  expect(fs.readFileSync(source)).toEqual(original);
});

it('rejects corrupt, incompatible, missing and traversal snapshots without public internals', async () => {
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const snapshot = await server.db.createBackup();
  const probe = new Database(path.join(server.db.backupsDir, snapshot.fileName));
  probe.exec('DROP TABLE sessions'); probe.close();
  for (const fileName of [snapshot.fileName, '../newsroom.sqlite', 'missing']) {
    const response = await admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName });
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).not.toContain(server.dir);
  }
  fs.writeFileSync(path.join(server.db.backupsDir, snapshot.fileName), 'corrupt');
  expect((await admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName: snapshot.fileName })).status).toBe(400);
  expect(fs.readdirSync(path.join(server.dir, 'rehearsals'))).toEqual([]);
});

it('restricts rehearsal access and rejects concurrent operations', async () => {
  const snapshot = await server.db.createBackup();
  expect((await request(server.app).post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web')).status).toBe(401);
  const journalist = await loginAgent(server.app, 'journalist@akhbar.tv');
  expect((await journalist.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web')).status).toBe(403);
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const original = fs.promises.copyFile.bind(fs.promises);
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  const copy = vi.spyOn(fs.promises, 'copyFile').mockImplementationOnce(async (...args) => { entered(); await blocked; return original(...args); });
  try {
    const pending = admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName: snapshot.fileName }).then(r => r);
    await started;
    expect((await admin.post('/api/v1/db/backups').set('X-NRCS-Client', 'web')).status).toBe(409);
    release(); expect((await pending).status).toBe(200);
  } finally { release(); copy.mockRestore(); }
});

it('cleans temporary copies after copy failure', async () => {
  const snapshot = await server.db.createBackup();
  const admin = await loginAgent(server.app, 'admin@akhbar.tv');
  const copy = vi.spyOn(fs.promises, 'copyFile').mockRejectedValueOnce(new Error('private-path'));
  try {
    expect((await admin.post('/api/v1/db/backups/rehearse').set('X-NRCS-Client', 'web').send({ fileName: snapshot.fileName })).status).toBe(400);
    expect(fs.readdirSync(path.join(server.dir, 'rehearsals'))).toEqual([]);
  } finally { copy.mockRestore(); }
});

it('preserves an old selected source when pre-restore retention is one', async () => {
  const identity = server.db.dbId;
  const snapshot = await server.db.createBackup();
  const selected = path.join(server.db.backupsDir, snapshot.fileName);
  fs.renameSync(selected, path.join(server.db.backupsDir, 'newsroom_backup_2000-01-01T00-00-00Z.sqlite'));
  await expect(server.db.restoreBackup('newsroom_backup_2000-01-01T00-00-00Z.sqlite', 1)).resolves.toBeUndefined();
  expect(server.db.dbId).toBe(identity);
  expect(server.db.isHealthy()).toBe(true);
});

it('keeps the original database usable if atomic replacement fails', async () => {
  const snapshot = await server.db.createBackup();
  server.db.writeRow('guests', 'keep-on-failure', { id: 'keep-on-failure', fullName: 'احتفظ بي' }, 0, 'test');
  const raw = (server.db as any).db;
  const originalPrepare = raw.prepare.bind(raw);
  const promote = server.db.engine === 'postgresql'
    ? vi.spyOn(raw, 'prepare').mockImplementation((sql: string) => {
      if (sql === 'DELETE FROM "entities"') throw new Error('replacement denied');
      return originalPrepare(sql);
    })
    : vi.spyOn(fs, 'renameSync').mockImplementationOnce(() => { throw new Error('replacement denied'); });
  try {
    await expect(server.db.restoreBackup(snapshot.fileName, 20)).rejects.toThrow('replacement denied');
    expect(server.db.getRow('guests', 'keep-on-failure')?.d.fullName).toBe('احتفظ بي');
    expect(server.db.isHealthy()).toBe(true);
  } finally { promote.mockRestore(); }
});

it('cleans abandoned rehearsal directories but preserves unrelated data and rejects linked roots', async () => {
  const root = path.join(server.dir, 'rehearsals');
  fs.mkdirSync(path.join(root, 'rehearsal-abandoned'), { recursive: true });
  fs.mkdirSync(path.join(root, 'keep-unrelated'), { recursive: true });
  await cleanupRehearsals(root);
  expect(fs.readdirSync(root)).toEqual(['keep-unrelated']);
  const linked = path.join(server.dir, 'linked-rehearsals');
  fs.symlinkSync(root, linked, 'junction');
  await expect(cleanupRehearsals(linked)).rejects.toThrow();
  expect(fs.readdirSync(root)).toEqual(['keep-unrelated']);
});


it('restores bell records but does not replay an old outbound push digest journal', async () => {
  const id = 'historical-push-digest';
  server.db.writeRow('notifications', id, { id, userId: 'usr-1', isRead: false }, 0, null);
  const now = new Date();
  server.db.deferQuietPush('usr-1', id, new Date(now.valueOf() + 60_000).toISOString());
  const snapshot = await server.db.createBackup();
  await server.db.restoreBackup(snapshot.fileName);
  expect(server.db.getRow('notifications', id)?.d).toMatchObject({ isRead: false });
  expect(server.db.pendingQuietPushUsers(now.toISOString())).toEqual([]);
  expect(Number(server.db.getMeta('notify_delivery_rev'))).toBe(server.db.currentRev());
});
