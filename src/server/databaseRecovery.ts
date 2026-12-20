import { backupGraphicsInventory } from './backupGraphicsInventory';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';
import type { NewsroomDatabase } from './db';
import type { BackupRehearsal } from '../shared/databaseDiagnostics';
import { APP_VERSION } from '../shared/releaseVersion';
import { backupHash, fetchPrimaryBackupSnapshot, primaryBackupBundleReader, readPrimaryBackup, withPrimaryBackupStaging } from './primaryBackupStorage';
import { verifyBackupBundle, type BackupSnapshotInventory } from './backupBundleVerification';

export class DatabaseOperationBusy extends Error {}
export class DatabaseOperationLock {
  private busy = false;
  async run<T>(work: () => Promise<T>): Promise<T> {
    if (this.busy) throw new DatabaseOperationBusy('Database operation busy');
    this.busy = true;
    try { return await work(); } finally { this.busy = false; }
  }
}
const locks = new WeakMap<NewsroomDatabase, DatabaseOperationLock>();
export function databaseOperationLock(db: NewsroomDatabase) {
  let lock = locks.get(db);
  if (!lock) { lock = new DatabaseOperationLock(); locks.set(db, lock); }
  return lock;
}

const TEMP_NAME = /^rehearsal-[a-zA-Z0-9_-]+$/;
const REHEARSAL_EVIDENCE = 'last-backup-rehearsal.json';
export const BACKUP_REHEARSAL_VERSION = APP_VERSION;

export function readRehearsalEvidence(dataDir: string): string | null {
  try {
    return fs.readFileSync(path.join(dataDir, REHEARSAL_EVIDENCE), 'utf8');
  } catch {
    return null;
  }
}

async function recordRehearsal(dataDir: string, result: BackupRehearsal) {
  const target = path.join(dataDir, REHEARSAL_EVIDENCE);
  const pending = `${target}.${crypto.randomUUID()}.tmp`;
  try {
    await fs.promises.writeFile(pending, JSON.stringify({ at: result.checkedAt, fileName: result.fileName }), { flag: 'wx', mode: 0o600 });
    await fs.promises.rename(pending, target);
  } finally {
    await fs.promises.unlink(pending).catch(() => {});
  }
}
function ensureRoot(root: string) {
  fs.mkdirSync(root, { recursive: true });
  if (fs.lstatSync(root).isSymbolicLink() || !fs.lstatSync(root).isDirectory()) throw new Error('Unsafe temporary directory');
}
export async function cleanupRehearsals(tempRoot: string): Promise<void> {
  ensureRoot(tempRoot);
  for (const name of fs.readdirSync(tempRoot)) {
    if (!TEMP_NAME.test(name)) continue;
    const target = path.resolve(tempRoot, name);
    if (path.dirname(target) !== path.resolve(tempRoot)) continue;
    const stat = fs.lstatSync(target);
    if (stat.isDirectory() && !stat.isSymbolicLink()) await fs.promises.rm(target, { recursive: true, force: true });
  }
}

export async function withBackupSource<T>(db: NewsroomDatabase, fileName: string, work: (source: string) => Promise<T>): Promise<T> {
  const primary = readPrimaryBackup(db.dataDir, fileName);
  if (!primary) return work(db.backupFilePath(fileName));
  return withPrimaryBackupStaging(db.dataDir, async directory => {
    const copy = path.join(directory, 'snapshot.sqlite');
    await fetchPrimaryBackupSnapshot(db.dataDir, primary, copy);
    return work(copy);
  });
}

export async function withStableBackup<T>(db: NewsroomDatabase, fileName: string, tempRoot: string,
  work: (source: string, sha256: string, directory: string, primary: ReturnType<typeof readPrimaryBackup>) => Promise<T>): Promise<T> {
  const primary = readPrimaryBackup(db.dataDir, fileName);
  ensureRoot(tempRoot);
  const directory = await fs.promises.mkdtemp(path.join(tempRoot, 'rehearsal-'));
  try {
    const copy = path.join(directory, 'snapshot.sqlite');
    if (primary) {
      await fetchPrimaryBackupSnapshot(db.dataDir, primary, copy);
      return await work(copy, primary.sha256, directory, primary);
    }
    await fs.promises.copyFile(db.backupFilePath(fileName), copy, fs.constants.COPYFILE_EXCL);
    return await work(copy, await backupHash(copy), directory, primary);
  } finally {
    await fs.promises.rm(directory, { recursive: true, force: true });
  }
}

export async function rehearseBackup(db: NewsroomDatabase, fileName: string, tempRoot: string,
  inspectCloud?: typeof import('./storage').checkBackupCloudCopy): Promise<BackupRehearsal> {
  const result = await withStableBackup<BackupRehearsal>(db, fileName, tempRoot, async (source, sha256, directory, primary) => {
    const bundle = primary ? directory : db.backupFilePath(fileName) + '.bundle';
    // Older standalone snapshots have no associated media bundle.
    const exists = primary || await fs.promises.lstat(bundle).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'ENOENT') throw error;
      return null;
    });
    const bytes = exists ? (await fs.promises.stat(source)).size : 0;
    // The isolated probe can migrate an older snapshot before checking compatibility.
    const probe = new Database(source, { fileMustExist: true });
    const counts: Record<string, number> = {};
    let uploads: BackupSnapshotInventory['uploads'] | undefined;
    let graphics: BackupSnapshotInventory['graphics'];
    let rollback: BackupRehearsal['rollback'];
    const mediaScope: NonNullable<BackupRehearsal['mediaScope']> = {
      bundle: !!exists, uploads: 0, externalOnly: 0, cloudReferences: 0, sample: [],
    };
    let references: { uploadId: string; target: 'dropbox' | 'gdrive'; path: string; bytes: number; total: number }[] = [];
    let sameDatabase = false;
    try {
      if (probe.pragma('integrity_check', { simple: true }) !== 'ok') throw new Error('Invalid snapshot');
      db.checkBackupSchema(probe);
      const meta = probe.prepare('SELECT value FROM meta WHERE key = ?').pluck();
      const identity = meta.get('db_id');
      sameDatabase = !!identity && identity === db.getMeta('db_id');
      const snapshotRevision = Number(meta.get('rev'));
      const currentRevision = db.currentRev();
      if (sameDatabase && Number.isSafeInteger(snapshotRevision) && snapshotRevision >= Number(db.getMeta('tombstone_floor') ?? 0) &&
          snapshotRevision <= currentRevision) {
        const rows = db.rollbackEditorialRows(snapshotRevision, currentRevision);
        const previous = probe.prepare('SELECT rev, deleted FROM entities WHERE collection = ? AND id = ?');
        const records = rows.slice(0, 100).map(({ collection, id, rev, deleted, changedAt }) => {
          const before = previous.get(collection, id) as { rev: number; deleted: number } | undefined;
          return { collection, id, rev, changedAt, deleted: !!deleted, beforeRev: before?.rev, beforeDeleted: !!before?.deleted };
        });
        rollback = { snapshotRevision, currentRevision, affected: db.rollbackImpact(snapshotRevision, currentRevision), records, more: rows.length > 100 };
      }
      references = probe.prepare(`SELECT u.id AS uploadId, u.size_bytes AS bytes, c.target, c.remote_path AS path,
        COUNT(*) OVER () AS total FROM uploads u JOIN upload_copies c ON u.id = c.upload_id
        WHERE c.state = 'DONE' AND c.target IN ('dropbox','gdrive') AND c.remote_path <> ''
        ORDER BY u.local_evicted DESC, u.id, c.target LIMIT 10`).all() as typeof references;
      mediaScope.cloudReferences = references[0]?.total ?? 0;
      mediaScope.uploads = Number(probe.prepare('SELECT (SELECT COUNT(*) FROM uploads) + (SELECT COUNT(*) FROM work_uploads)').pluck().get());
      mediaScope.externalOnly = Number(probe.prepare("SELECT COUNT(*) FROM uploads WHERE local_evicted = 1 OR stored_name = ''").pluck().get());
      const rows = probe.prepare('SELECT collection, COUNT(*) AS count FROM entities WHERE deleted = 0 GROUP BY collection').all() as { collection: string; count: number }[];
      for (const row of rows) if (db.isKnownCollection(row.collection)) counts[row.collection] = row.count;
      graphics = backupGraphicsInventory(probe);
      if (!exists && graphics.length) throw new Error('Standalone backup is missing its private graphics inventory');
      if (exists) {
        const columns = probe.pragma('table_info(uploads)') as { name: string }[];
        const evictable = columns.some(column => column.name === 'local_evicted');
        const hasWorkUploads = !!probe.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'work_uploads'").get();
        uploads = [
          ...(probe.prepare('SELECT stored_name, size_bytes' + (evictable ? ', local_evicted' : '') + ' FROM uploads').all() as BackupSnapshotInventory['uploads']),
          ...(hasWorkUploads ? (probe.prepare('SELECT stored_name, size_bytes, 0 AS local_evicted FROM work_uploads').all() as BackupSnapshotInventory['uploads']) : []),
        ];
      }
    } finally { probe.close(); }
    let mediaVerified = false;
    if (uploads) {
      const fetchFile = primary ? await primaryBackupBundleReader(db.dataDir, primary) : undefined;
      const inventory = { sha256, bytes, uploads, graphics };
      const verified = await verifyBackupBundle(bundle, { inventory, fetchFile });
      if (verified.valid === false) throw new Error(verified.reason);
      mediaVerified = verified.mediaVerified;
    }
    if (references.length) {
      const inspect = inspectCloud ?? (await import('./storage')).checkBackupCloudCopy;
      const signal = AbortSignal.timeout(8_000);
      const timeout = new Promise<'unverified'>(resolve => signal.addEventListener('abort', () => resolve('unverified'), { once: true }));
      mediaScope.sample = await Promise.all(references.map(async reference => ({
        uploadId: reference.uploadId, target: reference.target,
        status: sameDatabase ? await Promise.race([inspect(db, reference, signal).catch(() => 'unverified' as const), timeout]) : 'unverified' as const,
      })));
    }
    return { fileName, sha256, checkedAt: new Date().toISOString(), version: BACKUP_REHEARSAL_VERSION, compatible: true,
      counts, mediaVerified, mediaScope, rollback };
  });
  // Evidence survives restart without writing to the newsroom database being rehearsed.
  await recordRehearsal(db.dataDir, result);
  return result;
}
