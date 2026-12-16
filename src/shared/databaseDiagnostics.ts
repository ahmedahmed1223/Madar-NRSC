import type { PrimaryBackupsTarget } from './storage';

export interface RecentServerError { id: string; at: string; message: string }


export interface RecentServerErrors { since: string; entries: RecentServerError[]; journalHealth?: 'ok' | 'degraded' | 'memory' }
export interface BackupStatus {
  incidents?: BackupIncident[];
  lastSnapshotAt: string | null;
  lastAttempt: { at: string; status: 'ok' | 'failed' } | null;
  lastDelivery: { at: string; status: 'ok' | 'failed' } | null;
  lastVerifiedExternal?: VerifiedExternalBackup | null;
  lastRehearsal?: { at: string; fileName: string } | null;
  intervalHours: number;
  overdue: boolean;
  count: number;
  primaryTarget?: PrimaryBackupsTarget;
  primaryDisabled?: boolean;
  primaryConfigured?: boolean;
  primaryDestinations?: { dropbox: boolean; gdrive: boolean; nas: boolean };
}
export interface VerifiedExternalBackup { at: string; fileName: string; targets: ('directory' | 'remote')[] }
export interface BackupIncident { id: 'snapshot-failure' | 'delivery-failure' | 'overdue'; active: boolean; openedAt: string; recoveredAt?: string }
export interface BackupVerification { valid: true; fileName: string; checkedAt: string; sha256: string }
export interface BackupRehearsal {
  fileName: string; sha256: string; checkedAt: string; version: string;
  compatible: true; counts: Record<string, number>; mediaVerified: boolean;
  mediaScope?: {
    bundle: boolean; uploads: number; externalOnly: number; cloudReferences: number;
    sample: { uploadId: string; target: 'dropbox' | 'gdrive'; status: 'available' | 'missing' | 'mismatch' | 'unverified' }[];
  };
  rollback?: {
    snapshotRevision: number; currentRevision: number;
    affected: { collection: string; count: number; deleted: number }[];
    records?: { collection: string; id: string; rev: number; changedAt: string; deleted: boolean; beforeRev?: number; beforeDeleted: boolean }[];
    more?: boolean;
  };
}
export interface DatabaseDiagnosticReport {
  journalHealth: 'ok' | 'degraded' | 'memory';
  version: string; generatedAt: string; uptimeSeconds: number; ready: boolean;
  backup: BackupStatus; errors: RecentServerErrors;
}
