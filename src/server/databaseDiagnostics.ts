import type { NewsroomDatabase } from './db';
import type { BackupStatus } from '../shared/databaseDiagnostics';
import { storageOf } from '../shared/storage';
import { backupIncidents } from './backupIncidents';
import { lastVerifiedExternalBackup } from './backupDelivery';
import { readRehearsalEvidence } from './databaseRecovery';
import { listAllBackupFiles, type BackupTransportConfig } from './primaryBackupStorage';

function attempt(value: string | undefined | null): BackupStatus['lastAttempt'] {
  try {
    const parsed = JSON.parse(value || 'null');
    return parsed && ['ok', 'failed'].includes(parsed.status) && Number.isFinite(Date.parse(parsed.at))
      ? { at: new Date(Date.parse(parsed.at)).toISOString(), status: parsed.status } : null;
  } catch { return null; }
}
function rehearsal(value: string | null | undefined): BackupStatus['lastRehearsal'] {
  try {
    const entry = JSON.parse(value || 'null');
    const at = Date.parse(entry?.at);
    return Number.isFinite(at) && typeof entry.fileName === 'string' && /^newsroom_backup_[\w-]+\.sqlite$/.test(entry.fileName)
      ? { at: new Date(at).toISOString(), fileName: entry.fileName } : null;
  } catch { return null; }
}

export function nextBackupDelayMs(
  intervalHours: number,
  lastDelivery: BackupStatus['lastDelivery'],
  lastAttempt: BackupStatus['lastAttempt'],
  now = Date.now(),
): number | null {
  if (!Number.isInteger(intervalHours) || intervalHours <= 0) return null;
  const intervalMs = intervalHours * 60 * 60 * 1000;
  if (lastDelivery?.status === 'failed' || lastAttempt?.status === 'failed') return Math.min(intervalMs, 60 * 60 * 1000);
  if (!lastDelivery || lastDelivery.status !== 'ok') return Math.min(intervalMs, 60 * 1000);
  const deliveredAt = Date.parse(lastDelivery.at);
  if (!Number.isFinite(deliveredAt)) return Math.min(intervalMs, 60 * 1000);
  const elapsed = Math.max(0, now - deliveredAt);
  return Math.max(Math.min(intervalMs, 60 * 1000), intervalMs - elapsed);
}

/** The monitor only needs scheduler metadata. Avoid enumerating files or contacting external storage. */
export function backupScheduleHealth(db: NewsroomDatabase, intervalHours: number, now = Date.now()) {
  const effectiveInterval = scheduledBackupInterval(db, intervalHours);
  const lastAttempt = attempt(db.getMeta('backup_last_attempt'));
  const lastDelivery = attempt(db.getMeta('backup_last_delivery'));
  const lastCompleteDeliveryAt = lastDelivery?.status === 'ok' ? Date.parse(lastDelivery.at) : NaN;
  const primaryTarget = storageOf(db.getRow('settings', 'singleton')?.d).primaryBackups;
  return { intervalHours: effectiveInterval, primaryTarget, primaryDisabled: primaryTarget === 'none',
    overdue: effectiveInterval > 0 && (!Number.isFinite(lastCompleteDeliveryAt) || now - lastCompleteDeliveryAt > effectiveInterval * 3600000),
    lastAttempt, lastDelivery };
}
export function backupStatus(db: NewsroomDatabase, intervalHours: number, destinations: BackupTransportConfig = {}): BackupStatus {
  const files = listAllBackupFiles(db);
  const lastSnapshotAt = files[0]?.createdAt || null;
  return { lastSnapshotAt, count: files.length, ...backupScheduleHealth(db, intervalHours), incidents: backupIncidents(db),
    lastVerifiedExternal: lastVerifiedExternalBackup(db, destinations), lastRehearsal: rehearsal(readRehearsalEvidence(db.dataDir)) };
}

export function scheduledBackupInterval(db: NewsroomDatabase, serverIntervalHours: number): number {
  const storage = storageOf(db.getRow('settings', 'singleton')?.d);
  return storage.primaryBackups !== 'none' && storage.scheduledBackups ? serverIntervalHours : 0;
}
