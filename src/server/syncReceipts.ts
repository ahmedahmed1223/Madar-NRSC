import { createHash } from 'node:crypto';
import { isCollectionName, type EntityRow, type SyncOp } from '../shared/collections';

export const SYNC_RECEIPT_PREFIX = 'sync_receipt:';
const RECEIPT_WINDOW_MS = 2 * 60 * 60 * 1000;
export type SyncReceipt = Pick<EntityRow, 'c' | 'id' | 'v' | 'p' | 'deleted'> & { digest: string; expiresAt: string; partialCard?: true };

export function syncReceiptKey(actorId: string, op: SyncOp): string | undefined {
  if (typeof op?.requestId !== 'string' || !/^[a-f0-9]{32}$/.test(op.requestId) || !isCollectionName(op.c)) return;
  return SYNC_RECEIPT_PREFIX + actorId + ':' + op.requestId;
}

export const syncReceiptDigest = (op: SyncOp) => createHash('sha256')
  .update(JSON.stringify([op.c, op.id, op.op, op.baseV, op.p, op.d,
    ...(op.upcomingAirStartedAt === undefined ? [] : [op.upcomingAirStartedAt])])).digest('hex');
export const syncReceiptExpiration = () => new Date(Date.now() + RECEIPT_WINDOW_MS).toISOString();
