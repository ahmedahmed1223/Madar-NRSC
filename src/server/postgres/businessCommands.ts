import type { CollectionName, SyncOp, SyncOpResult } from '../../shared/collections';
import type { TrashCollection } from '../../shared/trash';
import type { StoredSecretsOptions } from '../storedSecrets';

export type BusinessActor = { userId: string; sessionId: string; ip?: string };
export type AccountCredentials = { email: string; hash: string; temporaryHours: number };
export type BusinessInputs = {
  sync: { op: SyncOp };
  restore: { collection: TrashCollection; id: string; baseV: number };
  createAccount: { id: string; profile: Record<string, unknown>; credentials: AccountCredentials };
};
export type BusinessOutput = { result: SyncOpResult; revision: number; collections: CollectionName[] };
export type BusinessCommand = { [Kind in keyof BusinessInputs]: { kind: Kind; input: BusinessInputs[Kind] } }[keyof BusinessInputs];

export type BusinessWorkerOptions = {
  schema: string;
  connectionString: string;
  dataDir: string;
  databaseId: string;
  storedSecrets?: StoredSecretsOptions;
};

export type BusinessRequest = { actor: BusinessActor; command: BusinessCommand; flags?: { video: boolean } };
export type BusinessResponse =
  | { ok: true; output: BusinessOutput }
  | { ok: false; unavailable?: boolean; status?: number; message?: string; code?: string };

export class BusinessWriteError extends Error {
  constructor(readonly status: number, message: string, readonly code?: string) {
    super(message);
  }
}

export const sessionChanged: SyncOpResult = {
  ok: false, code: 'SYNC_SESSION_CHANGED', message: 'انتهت الجلسة أو تغيّرت صلاحيات الحساب',
};
