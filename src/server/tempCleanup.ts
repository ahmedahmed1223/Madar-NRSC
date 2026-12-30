import fs from 'node:fs';
import path from 'node:path';

export interface TempCleanupOptions {
  now?: number;
  uploadPartsMaxAgeMs?: number;
  resumableMaxAgeMs?: number;
  mediaStagingMaxAgeMs?: number;
  rehearsalMaxAgeMs?: number;
  backupStagingMaxAgeMs?: number;
}

export interface TempCleanupResult {
  uploadParts: number;
  mediaStaging: number;
  resumable: number;
  intakeParts: number;
  rehearsals: number;
  backupStaging: number;
  metadataStaging: number;
  total: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const GENERATED = '[a-z0-9]{8,9}-[a-z0-9]{10,12}';
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const UPLOAD = new RegExp('^(?:upl|wupl)-' + GENERATED + '[.][a-z0-9]+[.]part$');
const MEDIA = new RegExp('^(?:upl-' + GENERATED + '[.][a-z0-9]+|copy-' + GENERATED + ')[.]part$');
const STAGE = new RegExp('^(upl-(?:' + GENERATED + '|[A-Za-z0-9_-]{32})|' + UUID + ')[.](?:json(?:[.]tmp)?|part)$');
const INTAKE = new RegExp('^([0-9]{13})-intake-' + GENERATED + '[.]part$');
const BACKUP = 'newsroom_backup_[0-9]{4}(?:-[0-9]{2}){2}T[0-9]{2}(?:-[0-9]{2}){2}-[0-9]{3}Z(?:_auto|_prerestore)?[.]sqlite';
const BUNDLE = new RegExp('^' + BACKUP + '[.]bundle[.]pending$');
const SNAPSHOT = new RegExp('^' + BACKUP + '[.][0-9a-f]{12}[.]tmp$');
const POINTER = new RegExp('^' + BACKUP + '[.]bundle-[0-9a-f]{16}-' + UUID + '[.]tmp$');
const EVIDENCE = new RegExp('^last-backup-rehearsal[.]json[.]' + UUID + '[.]tmp$');

function realDirectory(dir: string): boolean {
  try {
    let current = path.resolve(dir);
    for (;;) {
      if (!fs.lstatSync(current).isDirectory()) return false;
      const parent = path.dirname(current);
      if (parent === current) return true;
      current = parent;
    }
  } catch { return false; }
}

function entries(dir: string): fs.Dirent[] {
  try { return realDirectory(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []; }
  catch { return []; }
}

function staleFile(file: string, cutoff: number): boolean {
  return staleStat(fs.lstatSync(file), cutoff);
}

function staleStat(stat: fs.Stats, cutoff: number): boolean {
  return stat.isFile() && stat.nlink === 1 && stat.mtimeMs < cutoff;
}

// The copy queue runs more frequently than retention. Keep its I/O asynchronous
// and limit cleanup to the same generated files as the maintenance pass.
export async function cleanMediaStaging(dataDir: string, now = Date.now()): Promise<void> {
  const dir = path.join(dataDir, 'media-storage-staging');
  if (!realDirectory(dir)) return;
  const files = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of files) {
    if (!entry.isFile() || !MEDIA.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const stat = await fs.promises.lstat(file).catch(() => null);
    if (stat && staleStat(stat, now - DAY_MS) && realDirectory(dir)) {
      await fs.promises.unlink(file).catch(() => undefined);
    }
  }
}

function removeFile(file: string, cutoff: number): number {
  try {
    if (!realDirectory(path.dirname(file)) || !staleFile(file, cutoff)) return 0;
    fs.unlinkSync(file);
    return 1;
  } catch { return 0; }
}

// Directory timestamps do not reflect writes to existing children. A live,
// linked, unreadable or unexpectedly large subtree vetoes the whole cleanup.
function removeStage(root: string, cutoff: number): number {
  let remaining = 10000;
  const files: string[] = [];
  const directories: string[] = [];
  function stale(item: string, depth: number): boolean {
    if (--remaining < 0 || depth > 16) return false;
    const stat = fs.lstatSync(item);
    if (stat.mtimeMs >= cutoff) return false;
    if (stat.isFile()) {
      files.push(item);
      return stat.nlink === 1;
    }
    if (!stat.isDirectory()) return false;
    directories.push(item);
    return fs.readdirSync(item).every(name => stale(path.join(item, name), depth + 1));
  }
  try {
    if (!realDirectory(root) || !stale(root, 0) || !realDirectory(root)) return 0;
    // Never recursively delete a newly created file that was not inspected.
    for (const file of files) if (!removeFile(file, cutoff)) return 0;
    for (const dir of directories.reverse()) {
      if (!realDirectory(dir)) return 0;
      fs.rmdirSync(dir);
    }
    return 1;
  } catch { return 0; }
}

function clearResumable(root: string, cutoff: number): number {
  const groups = new Map<string, string[]>();
  for (const entry of entries(root)) {
    const id = STAGE.exec(entry.name)?.[1];
    if (!id) continue;
    const files = groups.get(id) ?? [];
    files.push(path.join(root, entry.name));
    groups.set(id, files);
  }
  let removed = 0;
  for (const [id, files] of groups) {
    // A chunk can be newer than the last metadata commit. Never expire a
    // session until every sibling, including an in-progress JSON write, is old.
    try {
      if (!files.every(file => staleFile(file, cutoff))) continue;
      const metadata = path.join(root, id + '.json');
      if (files.includes(metadata)) {
        if (fs.lstatSync(metadata).size > 1024 * 1024) continue;
        const stage = JSON.parse(fs.readFileSync(metadata, 'utf8'));
        if (stage?.id !== id || !Number.isFinite(stage.touchedAt) || stage.touchedAt >= cutoff) continue;
      }
      for (const file of files) removed += removeFile(file, cutoff);
    } catch { /* Skip incomplete or unreadable stages. */ }
  }
  return removed;
}

export function cleanupTemporaryFiles(dataDir: string, options: TempCleanupOptions = {}): TempCleanupResult {
  const now = options.now ?? Date.now();
  const uploadCutoff = now - (options.uploadPartsMaxAgeMs ?? 2 * HOUR_MS);
  const backupCutoff = now - (options.backupStagingMaxAgeMs ?? 6 * HOUR_MS);
  function clean(folder: string, pattern: RegExp, cutoff: number, directory = false): number {
    const root = path.join(dataDir, folder);
    let count = 0;
    for (const entry of entries(root)) {
      if (!pattern.test(entry.name)) continue;
      const target = path.join(root, entry.name);
      if (directory && entry.isDirectory()) count += removeStage(target, cutoff);
      if (!directory && entry.isFile()) count += removeFile(target, cutoff);
    }
    return count;
  }

  const uploadParts = clean('uploads', UPLOAD, uploadCutoff);
  const mediaStaging = clean('media-storage-staging', MEDIA, now - (options.mediaStagingMaxAgeMs ?? DAY_MS));
  const resumable = clearResumable(path.join(dataDir, 'resumable-media'), now - (options.resumableMaxAgeMs ?? 2 * HOUR_MS));
  let intakeParts = 0;
  const intake = path.join(dataDir, 'external-intake-parts');
  for (const entry of entries(intake)) {
    const match = INTAKE.exec(entry.name);
    if (match && Number(match[1]) <= now) intakeParts += removeFile(path.join(intake, entry.name), uploadCutoff);
  }
  const rehearsals = clean('rehearsals', /^rehearsal-[A-Za-z0-9]{6}$/, now - (options.rehearsalMaxAgeMs ?? 2 * HOUR_MS), true);
  const backupStaging = clean('backup-staging', /^backup-[A-Za-z0-9]{6}$/, backupCutoff, true)
    + clean('backups', BUNDLE, backupCutoff, true) + clean('backups', SNAPSHOT, backupCutoff)
    + clean('backup-catalog', POINTER, backupCutoff);
  const metadataStaging = clean('', /^database-engine\.json\.[0-9a-f]{12}\.tmp$/, backupCutoff)
    + clean('', EVIDENCE, backupCutoff);
  const total = uploadParts + mediaStaging + resumable + intakeParts + rehearsals + backupStaging + metadataStaging;
  return { uploadParts, mediaStaging, resumable, intakeParts, rehearsals, backupStaging, metadataStaging, total };
}
