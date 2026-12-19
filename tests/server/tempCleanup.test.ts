import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createTestServer } from '../helpers';
import { runRetention } from '../../src/server/retention';
import { cleanupTemporaryFiles } from '../../src/server/tempCleanup';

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
  it('removes stale temporary files and staging directories while keeping active and permanent files', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'madar-tmp-clean-'));
    tempDirs.push(dir);
    const now = Date.now();
    const oldMs = now - 3 * 60 * 60 * 1000;
    const veryOldMs = now - 26 * 60 * 60 * 1000;
    const freshMs = now - 5 * 60 * 1000;

    // 1. uploads/*.part vs permanent uploads
    const oldUploadPart = writeAged(path.join(dir, 'uploads', 'upl-stale1.mp4.part'), 'part', oldMs);
    const oldWorkPart = writeAged(path.join(dir, 'uploads', 'wupl-stale2.txt.part'), 'part', oldMs);
    const freshUploadPart = writeAged(path.join(dir, 'uploads', 'upl-fresh.mp4.part'), 'part', freshMs);
    const permanentUpload = writeAged(path.join(dir, 'uploads', 'upl-keep.mp4'), 'video', veryOldMs);

    // 2. media-storage-staging
    const oldMediaStaging = writeAged(path.join(dir, 'media-storage-staging', 'copy-old.part'), 'copy', veryOldMs);
    const freshMediaStaging = writeAged(path.join(dir, 'media-storage-staging', 'upl-fresh.part'), 'copy', freshMs);

    // 3. resumable-media: expired stage, orphan .part / .json.tmp, and active stage
    const expiredId = 'upl-expired-stage';
    const expiredJson = writeAged(
      path.join(dir, 'resumable-media', `${expiredId}.json`),
      JSON.stringify({ id: expiredId, touchedAt: oldMs }),
      oldMs,
    );
    const expiredPart = writeAged(path.join(dir, 'resumable-media', `${expiredId}.part`), 'bytes', oldMs);
    const expiredTmp = writeAged(path.join(dir, 'resumable-media', `${expiredId}.json.tmp`), '{}', oldMs);

    const orphanUuid = '12345678-1234-4234-8234-1234567890ab';
    const orphanPart = writeAged(path.join(dir, 'resumable-media', `${orphanUuid}.part`), 'orphan', oldMs);

    const activeId = 'upl-active-stage';
    const activeJson = writeAged(
      path.join(dir, 'resumable-media', `${activeId}.json`),
      JSON.stringify({ id: activeId, touchedAt: freshMs }),
      freshMs,
    );
    const activePart = writeAged(path.join(dir, 'resumable-media', `${activeId}.part`), 'bytes', freshMs);

    // 4. external-intake-parts
    const expiredIntake = writeAged(path.join(dir, 'external-intake-parts', `${now - 10_000}-intake-old.part`), 'x', oldMs);
    const activeIntake = writeAged(path.join(dir, 'external-intake-parts', `${now + 600_000}-intake-live.part`), 'x', oldMs);

    // 5. rehearsals
    const oldRehearsal = writeAged(path.join(dir, 'rehearsals', 'rehearsal-old', 'db.sqlite'), 'db', oldMs);
    fs.utimesSync(path.dirname(oldRehearsal), new Date(oldMs), new Date(oldMs));
    const freshRehearsal = writeAged(path.join(dir, 'rehearsals', 'rehearsal-fresh', 'db.sqlite'), 'db', freshMs);

    // 6. backup-staging and backups/*.pending
    const oldBackupStaging = writeAged(path.join(dir, 'backup-staging', 'backup-old', 'manifest.json'), '{}', veryOldMs);
    fs.utimesSync(path.dirname(oldBackupStaging), new Date(veryOldMs), new Date(veryOldMs));
    const oldPendingBackup = writeAged(path.join(dir, 'backups', 'madar-bundle.pending', 'newsroom.sqlite'), 'db', veryOldMs);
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

  it('runs automatically as part of runRetention', async () => {
    const server = await createTestServer();
    servers.push(server);
    const now = Date.now();
    const oldPart = writeAged(
      path.join(server.config.dataDir, 'uploads', 'upl-retention.mp4.part'),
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
