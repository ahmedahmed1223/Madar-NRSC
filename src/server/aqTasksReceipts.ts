import { createHash } from 'node:crypto';
import { authenticateBatch, parseBatch, parseItem, validateItem } from './aqTasksPhase1';

type Achievement = NonNullable<ReturnType<typeof parseItem>>;
type RejectReason = 'invalid_item' | 'invalid_metrics' | 'unknown_employee' | 'item_conflict';
type PersistedReceipt = Readonly<{
  batchId: string;
  accepted: number;
  duplicate: number;
  rejected: ReadonlyArray<{ index: number; code: RejectReason }>;
}>;
type StoredReceipt = { fingerprint: string; receipt: PersistedReceipt };
type WireReceipt = Readonly<{
  batchId: string;
  accepted: number;
  duplicates: number;
  rejected: ReadonlyArray<{ itemId: string; reason: RejectReason }>;
}>;

const reasons: ReadonlySet<RejectReason> = new Set(['invalid_item', 'invalid_metrics', 'unknown_employee', 'item_conflict']);

function wireReceipt(stored: PersistedReceipt, batchId: string, itemIds: readonly string[]): WireReceipt {
  if (!stored || stored.batchId !== batchId || !Number.isSafeInteger(stored.accepted) || stored.accepted < 0 ||
    !Number.isSafeInteger(stored.duplicate) || stored.duplicate < 0 || !Array.isArray(stored.rejected) ||
    stored.accepted + stored.duplicate + stored.rejected.length !== itemIds.length)
    throw Error('aq_invalid_persisted_receipt');
  const rejected: {itemId: string; reason: RejectReason}[] = [];
  const claimed = new Set<number>();
  for (const entry of stored.rejected) {
    if (!entry || !Number.isSafeInteger(entry.index) || !itemIds[entry.index] ||
      claimed.has(entry.index) || !reasons.has(entry.code)) throw Error('aq_invalid_persisted_receipt');
    claimed.add(entry.index);
    rejected.push({ itemId: itemIds[entry.index], reason: entry.code });
  }
  return { batchId, accepted: stored.accepted, duplicates: stored.duplicate, rejected };
}

type ReceiptTransaction = {
  getReceipt(batchId: string): StoredReceipt | undefined;
  getItemDigest(itemId: string): string | undefined;
  resolveEmployee(aqUserId: number): string | undefined;
  insertItem(item: Achievement, fingerprint: string, employeeId: string): void;
  getPending(itemId: string): { aqUserId: number; fingerprint?: string } | undefined;
  insertPending(itemId: string, aqUserId: number, fingerprint: string): void;
  clearPending(itemId: string): void;
  insertReceipt(batchId: string, stored: StoredReceipt): void;
};

export type AqReceiptStore = {
  /** All operations share a transaction that serializes writes for this connection.
   * Resolve only confirmed, eligible mappings for the configured station, not untrusted payload scope.
   * Return after committing; roll back on any error. */
  transact<T>(connectionId: string, process: (transaction: ReceiptTransaction) => T): T;
};

type Policy = Parameters<typeof authenticateBatch>[1] & { connectionId: string; origin: string };

class AqBatchConflict extends Error {
  readonly code = 'batch_conflict';
  constructor() {
    super('batch_conflict');
    this.name = 'AqBatchConflict';
  }
}

function itemFingerprint(item: Achievement): string {
  // Include logical source fields only. The matched Madar employee is not part of the source identity.
  return createHash('sha256').update(JSON.stringify([
    item.itemId, item.kind, item.occurredAt, item.employeeAqId, item.departmentAqId, item.title, item.link,
    Object.entries(item.metrics).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
  ])).digest('hex');
}

/** Unmounted ingestion coordinator: authenticate and validate before database access.
 * The caller supplies the trusted server policy and the engine-specific transactional adapter. */
export function receiveAqBatch(
  request: Parameters<typeof authenticateBatch>[0],
  policy: Policy,
  store: AqReceiptStore,
  now: number = Date.now(),
): WireReceipt {
  const fingerprint = authenticateBatch(request, policy, now);
  const { batchId, items, itemIds } = parseBatch(request.body);
  const validated = items.map(item => validateItem(item, policy.origin));
  return store.transact(policy.connectionId, transaction => {
    const existing = transaction.getReceipt(batchId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new AqBatchConflict();
      // Reproject old index-based storage only against the exact authenticated original bytes.
      return wireReceipt(existing.receipt, batchId, itemIds);
    }

    let accepted = 0;
    let duplicate = 0;
    const rejected: Array<{ index: number; code: RejectReason }> = [];
    validated.forEach((item, index) => {
      if (typeof item === 'string') {
        rejected.push({ index, code: item });
        return;
      }
      const itemDigest = itemFingerprint(item);
      const prior = transaction.getItemDigest(item.itemId);
      if (prior !== undefined) {
        if (prior === itemDigest) duplicate++;
        else rejected.push({ index, code: 'item_conflict' });
        return;
      }
      // Pin the original event across mapping delays without retaining rejected content.
      // Older pending markers only recorded the source employee.
      const pending = transaction.getPending(item.itemId);
      if (pending && (pending.aqUserId !== item.employeeAqId ||
          (pending.fingerprint !== undefined && pending.fingerprint !== itemDigest))) {
        rejected.push({ index, code: 'item_conflict' });
        return;
      }
      const employee = transaction.resolveEmployee(item.employeeAqId);
      if (employee === undefined) {
        if (!pending) transaction.insertPending(item.itemId, item.employeeAqId, itemDigest);
        rejected.push({ index, code: 'unknown_employee' });
        return;
      }
      transaction.insertItem(item, itemDigest, employee);
      if (pending) transaction.clearPending(item.itemId);
      accepted++;
    });
    const receipt: PersistedReceipt = {batchId, accepted, duplicate, rejected};
    transaction.insertReceipt(batchId, {fingerprint, receipt});
    return wireReceipt(receipt, batchId, itemIds);
  });
}
