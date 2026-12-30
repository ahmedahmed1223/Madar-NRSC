import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer } from '../helpers';
import { runRetention } from '../../src/server/retention';
import { cleanMediaStaging, cleanupTemporaryFiles } from '../../src/server/tempCleanup';
import { runStorageSync } from '../../src/server/storage';
import { clearAbandonedQueueFiles } from '../../integrations/ograf-studio/queue-cleanup.mjs';

const tempDirs: string[] = [];
const servers: Array<Awaited<ReturnType<typeof createTestServer>>> = [];

afterEach(() => {
  while (servers.length) servers.pop()?.close();
  while (tempDirs.length) fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
});

function writeAged(filePath: string, content: string, mtimeMs: number) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, content);
  const at = new Date(mtimeMs);
  fs.utimesSync(filePath, at, at);
  return filePath;
}

describe('cleanupTemporaryFiles', () => {
  it('applies the same ownership and age checks during storage sync as during retention', async () => {
    const server = await createTestServer({ STORAGE_SYNC_SECONDS: '0' });
    servers.push(server);
    const temp = path.join(server.dir, 'media-storage-staging');
    const now = Date.now(), expired = now - 2 * 86400000;
    const stale = writeAged(path.join(temp, 'upl-m33abcde-123456781234.mp4.part'), 'old export', expired);
    const active = writeAged(path.join(temp, 'copy-m33abcde-123456781234.part'), 'active', now);
    const unknown = writeAged(path.join(temp, 'upl-draft.mp4.part'), 'not ours', expired);
    await runStorageSync(server.db, server.config);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(active)).toBe(true);
    expect(fs.existsSync(unknown)).toBe(true);
  });

  it('removes stale temporary files and staging directories while keeping active and permanent files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-tmp-clean-'));
    tempDirs.push(dir);
    const now = Date.now();
    const oldMs = now - 3 * 60 * 60 * 1000;
    const veryOldMs = now - 26 * 60 * 60 * 1000;
    const freshMs = now - 5 * 60 * 1000;

    // 1. uploads/*.part vs permanent uploads
    const oldUploadPart = writeAged(path.join(dir, 'uploads', 'upl-m33abcde-000000001373.mp4.part'), 'part', oldMs);
    const oldWorkPart = writeAged(path.join(dir, 'uploads', 'wupl-m33abcde-000000001474.txt.part'), 'part', oldMs);
    const freshUploadPart = writeAged(path.join(dir, 'uploads', 'upl-m33abcde-000000001578.mp4.part'), 'part', freshMs);
    const permanentUpload = writeAged(path.join(dir, 'uploads', 'upl-keep.mp4'), 'video', veryOldMs);

    // 2. media-storage-staging
    const oldMediaStaging = writeAged(path.join(dir, 'media-storage-staging', 'copy-m33abcde-000000001833.part'), 'copy', veryOldMs);
    const freshMediaStaging = writeAged(path.join(dir, 'media-storage-staging', 'upl-m33abcde-abcde1234567.mov.part'), 'copy', freshMs);

    // 3. resumable-media: expired stage, orphan .part / .json.tmp, and active stage
    const expiredId = 'upl-m33abcde-000000002095';
    const expiredJson = writeAged(
      path.join(dir, 'resumable-media', `${expiredId}.json`),
      JSON.stringify({ id: expiredId, touchedAt: oldMs }),
      oldMs,
    );
    const expiredPart = writeAged(path.join(dir, 'resumable-media', `${expiredId}.part`), 'bytes', oldMs);
    const expiredTmp = writeAged(path.join(dir, 'resumable-media', `${expiredId}.json.tmp`), '{}', oldMs);

    const orphanUuid = '12345678-1234-4234-8234-1234567890ab';
    const orphanPart = writeAged(path.join(dir, 'resumable-media', `${orphanUuid}.part`), 'orphan', oldMs);

    const activeId = 'upl-m33abcde-000000002700';
    const activeJson = writeAged(
      path.join(dir, 'resumable-media', `${activeId}.json`),
      JSON.stringify({ id: activeId, touchedAt: freshMs }),
      freshMs,
    );
    const activePart = writeAged(path.join(dir, 'resumable-media', `${activeId}.part`), 'bytes', freshMs);

    // 4. external-intake-parts
    const expiredIntake = writeAged(path.join(dir, 'external-intake-parts', `${now - 10_000}-intake-m33abcde-000000003132.part`), 'x', oldMs);
    const activeIntake = writeAged(path.join(dir, 'external-intake-parts', `${now + 600_000}-intake-m33abcde-123456781234.part`), 'x', oldMs);

    // 5. rehearsals
    const oldRehearsal = writeAged(path.join(dir, 'rehearsals', 'rehearsal-Qm0ZK1', 'db.sqlite'), 'db', oldMs);
    fs.utimesSync(path.dirname(oldRehearsal), new Date(oldMs), new Date(oldMs));
    const freshRehearsal = writeAged(path.join(dir, 'rehearsals', 'rehearsal-0dZ79K', 'db.sqlite'), 'db', freshMs);

    // 6. backup-staging and backups/*.pending
    const oldBackupStaging = writeAged(path.join(dir, 'backup-staging', 'backup-1rT6Hs', 'manifest.json'), '{}', veryOldMs);
    fs.utimesSync(path.dirname(oldBackupStaging), new Date(veryOldMs), new Date(veryOldMs));
    const oldPendingBackup = writeAged(path.join(dir, 'backups', 'newsroom_backup_2026-07-21T12-12-12-122Z_auto.sqlite.bundle.pending', 'newsroom.sqlite'), 'db', veryOldMs);
    fs.utimesSync(path.dirname(oldPendingBackup), new Date(veryOldMs), new Date(veryOldMs));
    const realBackup = writeAged(path.join(dir, 'backups', 'newsroom-2026.zip'), 'zip', veryOldMs);

    const summary = cleanupTemporaryFiles(dir, { now });

    expect(summary).toEqual({
      uploadParts: 2,
      mediaStaging: 1,
      resumable: 4,
      intakeParts: 1,
      rehearsals: 1,
      backupStaging: 2,
      metadataStaging: 0,
      total: 11,
    });

    expect(fs.existsSync(oldUploadPart)).toBe(false);
    expect(fs.existsSync(oldWorkPart)).toBe(false);
    expect(fs.existsSync(freshUploadPart)).toBe(true);
    expect(fs.existsSync(permanentUpload)).toBe(true);

    expect(fs.existsSync(oldMediaStaging)).toBe(false);
    expect(fs.existsSync(freshMediaStaging)).toBe(true);

    expect(fs.existsSync(expiredJson)).toBe(false);
    expect(fs.existsSync(expiredPart)).toBe(false);
    expect(fs.existsSync(expiredTmp)).toBe(false);
    expect(fs.existsSync(orphanPart)).toBe(false);
    expect(fs.existsSync(activeJson)).toBe(true);
    expect(fs.existsSync(activePart)).toBe(true);

    expect(fs.existsSync(expiredIntake)).toBe(false);
    expect(fs.existsSync(activeIntake)).toBe(true);

    expect(fs.existsSync(path.dirname(oldRehearsal))).toBe(false);
    expect(fs.existsSync(freshRehearsal)).toBe(true);

    expect(fs.existsSync(path.dirname(oldBackupStaging))).toBe(false);
    expect(fs.existsSync(path.dirname(oldPendingBackup))).toBe(false);
    expect(fs.existsSync(realBackup)).toBe(true);
  });

  it('preserves active siblings, unknown names and owned files with fresh children', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-guard-'));
    tempDirs.push(dir);
    const now = Date.now(), old = now - 2 * 86400000;
    const keep: string[] = [];
    const stage = 'upl-' + 's'.repeat(32);
    const root = path.join(dir, 'resumable-media', stage);
    keep.push(writeAged(root + '.json', JSON.stringify({ id: stage, touchedAt: old }), old));
    keep.push(writeAged(root + '.part', 'active bytes', now));
    keep.push(writeAged(path.join(dir, 'backups', 'draft.pending', 'newsroom.sqlite'), 'not ours', old));
    keep.push(writeAged(path.join(dir, 'uploads', 'upl-draft.mp4.part'), 'not ours', old));
    const staging = path.join(dir, 'backup-staging', 'backup-q8kLb5');
    keep.push(writeAged(path.join(staging, 'manifest.json'), 'active', now));
    fs.utimesSync(staging, new Date(old), new Date(old));
    keep.push(writeAged(path.join(dir, 'database-engine.json'), 'live', old));
    keep.push(writeAged(path.join(dir, 'my-notes.tmp'), 'not ours', old));
    const removed = [
      writeAged(path.join(dir, 'database-engine.json.aabbeeff0011.tmp'), 'engine staging', old),
      writeAged(path.join(dir, 'last-backup-rehearsal.json.12345678-1234-4234-8234-1234567890ab.tmp'), 'evidence', old),
      writeAged(path.join(dir, 'backups', 'newsroom_backup_2026-01-21T11-12-14-510Z.sqlite.aabbeeff0011.tmp'), 'snapshot staging', old),
      writeAged(path.join(dir, 'backup-catalog', 'newsroom_backup_2026-01-21T11-12-14-510Z.sqlite.bundle-1234567890abcdef-12345678-1234-4234-8234-1234567890ab.tmp'), 'catalog staging', old),
    ];
    expect(cleanupTemporaryFiles(dir, { now })).toMatchObject({ metadataStaging: 2, backupStaging: 2, total: 4 });
    expect(cleanupTemporaryFiles(dir, { now }).total).toBe(0);
    for (const file of keep) expect(fs.existsSync(file)).toBe(true);
    for (const file of removed) expect(fs.existsSync(file)).toBe(false);
  });

  it('does not follow a linked root or purge a tree containing a linked child', async ({ skip }) => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-linked-'));
    tempDirs.push(dir);
    const now = Date.now(), old = now - 2 * 86400000;
    const outside = writeAged(path.join(dir, 'other', 'copy-m33abcde-123456781234.part'), 'outside', old);
    const rehearsal = path.join(dir, 'rehearsals', 'rehearsal-m11Zaa');
    const snapshot = writeAged(path.join(rehearsal, 'snapshot.sqlite'), 'old', old);
    try {
      fs.symlinkSync(path.join(dir, 'other'), path.join(dir, 'media-storage-staging'), 'junction');
      fs.symlinkSync(path.join(dir, 'other'), path.join(rehearsal, 'link'), 'junction');
    } catch (error) {
      if (process.platform === 'win32' && (error as NodeJS.ErrnoException).code === 'EPERM') return skip('Windows denies junction creation');
      throw error;
    }
    fs.utimesSync(rehearsal, new Date(old), new Date(old));
    await cleanMediaStaging(dir, now);
    expect(cleanupTemporaryFiles(dir, { now }).total).toBe(0);
    expect(fs.existsSync(outside)).toBe(true);
    expect(fs.existsSync(snapshot)).toBe(true);
  });

  it('cleans only stale worker lease groups and abandoned heartbeat writes', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-queue-'));
    tempDirs.push(dir);
    const now = Date.now(), old = now - 200000;
    const identity = fs.lstatSync(dir);
    const stale = '12345678-1234-4234-8234-1234567890ab';
    const live = '12345678-1234-4234-8234-1234567890cd';
    const remove = ['.ograf-' + stale, stale + '.result', stale + '.tmp', stale + '.new', stale + '.ogs'];
    const keep = ['.ograf-ready', live + '.ogs', 'draft.ogs', 'notes.tmp'];
    for (const name of [...remove, ...keep]) writeAged(path.join(dir, name), 'fixture', old);
    writeAged(path.join(dir, live + '.tmp'), 'in progress', now);
    expect(await clearAbandonedQueueFiles(dir, identity, now)).toBe(remove.length);
    expect(fs.readdirSync(dir).sort()).toEqual([...keep, live + '.tmp'].sort());
    expect(await clearAbandonedQueueFiles(dir, identity, now)).toBe(0);
  });

  it('runs automatically as part of runRetention', async () => {
    const server = await createTestServer();
    servers.push(server);
    const now = Date.now();
    const oldPart = writeAged(
      path.join(server.config.dataDir, 'uploads', 'upl-m33abcde-000000005756.mp4.part'),
      'stale-bytes',
      now - 5 * 60 * 60 * 1000,
    );

    const res = runRetention(
      server.db,
      server.config.dataDir,
      { trashDays: 30, notificationDays: 0, logDays: 0, auditLogDays: 0 },
      now,
    );

    expect(res.tempFiles.uploadParts).toBe(1);
    expect(fs.existsSync(oldPart)).toBe(false);
  });
});
