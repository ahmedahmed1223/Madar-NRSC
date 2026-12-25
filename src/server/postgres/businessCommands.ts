import type { AiUsageExportCommit } from '../aiUsageExportSchedule';
import type { PasswordPolicyProof } from '../accountSecurity';
import type { CollectionName, SyncOpResult } from '../../shared/collections';
import type { RetentionConfig } from '../retention';
import type { Operations } from './businessOperations';
import type { BusinessWorkerTrace } from './businessTrace';
import type { StoredSecretsOptions } from '../storedSecrets';

export type BusinessActor = { userId: string; sessionId: string; ip?: string };
export type AccountCredentials = { email: string; hash: string; proof: PasswordPolicyProof };
export type BusinessCommand<K extends keyof Operations = keyof Operations> = {
  [Kind in K]: { kind: Kind; input: Parameters<Operations[Kind]>[1] }
}[K];
export type BusinessResult<K extends keyof Operations> = ReturnType<Operations[K]>;
export type BusinessOutput<T = unknown> = { result: T; revision: number; collections: CollectionName[] };

export type PostgresWriterLease = { epoch: string; pid: number };

export type BusinessWorkerOptions = {
  schema: string;
  connectionString: string;
  dataDir: string;
  databaseId: string;
  writerLease: PostgresWriterLease;
  storedSecrets?: StoredSecretsOptions;
};

export type BusinessRequest<K extends keyof Operations = keyof Operations> = { actor: BusinessActor; command: BusinessCommand<K>; flags?: { video: boolean }; taskBlockedLedger?: boolean; experimentalTaskSync?: boolean; graphicsStudioDrafts?: boolean };
export type ScheduledWork = { job: 'publishNews' | 'bulletins' | 'workReminders' | 'personalReminders' | 'bulletinMedia' }
  | { job: 'housekeeping'; retention: RetentionConfig }
  | { job: 'aiUsageRetention'; retentionDays: number; now: number; batchSize?: number }
  | { job: 'aiConversationRetention'; now: number }
  | { job: 'aiBudgetAlerts'; now: number }
  | { job: 'aiUsageExport'; input: AiUsageExportCommit };
export type PostgresWork<K extends keyof Operations = keyof Operations> = BusinessRequest<K> | ScheduledWork;
export type BusinessResponse = (
  | { ok: true; output: BusinessOutput }
  | { ok: false; unavailable?: boolean; status?: number; message?: string; code?: string }) & { trace?: BusinessWorkerTrace };

export class BusinessWriteError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export const sessionChanged: SyncOpResult = {
  ok: false, code: 'SYNC_SESSION_CHANGED', message: 'انتهت الجلسة أو تغيّرت صلاحيات الحساب',
};
