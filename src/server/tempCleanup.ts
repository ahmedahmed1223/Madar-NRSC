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
  total: number;
}

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

const UPLOAD_PART_RE = /^(?:upl|wupl)-[A-Za-z0-9_-]+\.[a-z0-9]+\.part$/;
const MEDIA_STAGING_PART_RE = /^(?:upl|copy)-[A-Za-z0-9_.-]+\.part$/;
const RESUMABLE_STAGE_ID_RE = /^(?:upl-[A-Za-z0-9_-]+|[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i;
const INTAKE_PART_RE = /^(\d+)-[\w-]+\.part$/;

function readDirSafe(dir: string): fs.Dirent[] {
  try {
    return fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
}

function safeLstat(targetPath: string): fs.Stats | null {
  try {
    return fs.lstatSync(targetPath);
  } catch {
    return null;
  }
}

function isExpired(targetPath: string, now: number, maxAgeMs: number): boolean {
  const stat = safeLstat(targetPath);
  if (!stat) return false;
  if (maxAgeMs <= 0) return true;
  return now - stat.mtimeMs > maxAgeMs;
}

function removeExisting(targetPath: string, recursive = false): boolean {
  if (!safeLstat(targetPath)) return false;
  try {
    fs.rmSync(targetPath, { recursive, force: true });
    return true;
  } catch {
    return false;
  }
}

/**
 * Cleans stale or abandoned temporary files and staging directories on disk while
 * leaving active uploads and permanent files untouched.
 */
export function cleanupTemporaryFiles(dataDir: string, options: TempCleanupOptions = {}): TempCleanupResult {
  const now = options.now ?? Date.now();
  const uploadPartsMaxAgeMs = options.uploadPartsMaxAgeMs ?? 2 * HOUR_MS;
  const resumableMaxAgeMs = options.resumableMaxAgeMs ?? 2 * HOUR_MS;
  const mediaStagingMaxAgeMs = options.mediaStagingMaxAgeMs ?? DAY_MS;
  const rehearsalMaxAgeMs = options.rehearsalMaxAgeMs ?? 2 * HOUR_MS;
  const backupStagingMaxAgeMs = options.backupStagingMaxAgeMs ?? 6 * HOUR_MS;

  let uploadParts = 0;
  let mediaStaging = 0;
  let resumable = 0;
  let intakeParts = 0;
  let rehearsals = 0;
  let backupStaging = 0;

  const uploadsRoot = path.join(dataDir, 'uploads');
  for (const entry of readDirSafe(uploadsRoot)) {
    if (entry.isSymbolicLink() || !entry.isFile() || !UPLOAD_PART_RE.test(entry.name)) continue;
    const target = path.join(uploadsRoot, entry.name);
    if (isExpired(target, now, uploadPartsMaxAgeMs) && removeExisting(target)) uploadParts++;
  }

  const stagingRoot = path.join(dataDir, 'media-storage-staging');
  for (const entry of readDirSafe(stagingRoot)) {
    if (entry.isSymbolicLink() || !entry.isFile() || !MEDIA_STAGING_PART_RE.test(entry.name)) continue;
    const target = path.join(stagingRoot, entry.name);
    if (isExpired(target, now, mediaStagingMaxAgeMs) && removeExisting(target)) mediaStaging++;
  }

  const resumableRoot = path.join(dataDir, 'resumable-media');
  const resumableEntries = readDirSafe(resumableRoot);
  const removedStages = new Set<string>();
  for (const entry of resumableEntries) {
    if (entry.isSymbolicLink() || !entry.isFile() || !entry.name.endsWith('.json')) continue;
    const id = entry.name.slice(0, -5);
    if (!RESUMABLE_STAGE_ID_RE.test(id)) continue;
    const stageFile = path.join(resumableRoot, entry.name);
    let expired = false;
    try {
      const parsed = JSON.parse(fs.readFileSync(stageFile, 'utf8')) as { touchedAt?: unknown };
      if (typeof parsed?.touchedAt === 'number' && Number.isFinite(parsed.touchedAt)) {
        expired = resumableMaxAgeMs <= 0 || now - parsed.touchedAt > resumableMaxAgeMs;
      } else {
        expired = isExpired(stageFile, now, resumableMaxAgeMs);
      }
    } catch {
      expired = isExpired(stageFile, now, resumableMaxAgeMs);
    }
    if (!expired) continue;
    removedStages.add(id);
    if (removeExisting(stageFile)) resumable++;
    if (removeExisting(`${stageFile}.tmp`)) resumable++;
    if (removeExisting(path.join(resumableRoot, `${id}.part`))) resumable++;
  }
  for (const entry of resumableEntries) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const match = /^(.+)\.(?:part|json\.tmp)$/.exec(entry.name);
    if (!match) continue;
    const id = match[1]!;
    if (!RESUMABLE_STAGE_ID_RE.test(id) || removedStages.has(id)) continue;
    const stageFile = path.join(resumableRoot, `${id}.json`);
    const target = path.join(resumableRoot, entry.name);
    if (!safeLstat(stageFile) && isExpired(target, now, resumableMaxAgeMs) && removeExisting(target)) {
      resumable++;
    }
  }

  const intakeRoot = path.join(dataDir, 'external-intake-parts');
  for (const entry of readDirSafe(intakeRoot)) {
    if (entry.isSymbolicLink() || !entry.isFile()) continue;
    const match = INTAKE_PART_RE.exec(entry.name);
    if (!match || Number(match[1]) > now) continue;
    if (removeExisting(path.join(intakeRoot, entry.name))) intakeParts++;
  }

  const rehearsalsRoot = path.join(dataDir, 'rehearsals');
  for (const entry of readDirSafe(rehearsalsRoot)) {
    if (entry.isSymbolicLink() || !entry.name.startsWith('rehearsal-')) continue;
    const target = path.join(rehearsalsRoot, entry.name);
    if (isExpired(target, now, rehearsalMaxAgeMs) && removeExisting(target, true)) rehearsals++;
  }

  const primaryBackupStagingRoot = path.join(dataDir, 'backup-staging');
  for (const entry of readDirSafe(primaryBackupStagingRoot)) {
    if (entry.isSymbolicLink() || !entry.name.startsWith('backup-')) continue;
    const target = path.join(primaryBackupStagingRoot, entry.name);
    if (isExpired(target, now, backupStagingMaxAgeMs) && removeExisting(target, true)) backupStaging++;
  }

  const backupsRoot = path.join(dataDir, 'backups');
  for (const entry of readDirSafe(backupsRoot)) {
    if (entry.isSymbolicLink() || !entry.name.endsWith('.pending')) continue;
    const target = path.join(backupsRoot, entry.name);
    if (isExpired(target, now, backupStagingMaxAgeMs) && removeExisting(target, true)) backupStaging++;
  }

  const total = uploadParts + mediaStaging + resumable + intakeParts + rehearsals + backupStaging;
  return { uploadParts, mediaStaging, resumable, intakeParts, rehearsals, backupStaging, total };
}
