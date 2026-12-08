import { createHash } from 'node:crypto';
import { authenticateBatch, parseBatch, parseItem, validateItem } from './aqTasksPhase1';

type Achievement = NonNullable<ReturnType<typeof parseItem>>;
type RejectReason = 'invalid_item' | 'invalid_metrics' | 'unknown_employee' | 'item_conflict';
type Receipt = Readonly<{
  batchId: string;
  accepted: number;
  duplicate: number;
  rejected: ReadonlyArray<{ index: number; code: RejectReason }>;
}>;
type StoredReceipt = { fingerprint: string; receipt: Receipt };

type ReceiptTransaction = {
  getReceipt(batchId: string): StoredReceipt | undefined;
  getItemDigest(itemId: string): string | undefined;
  resolveEmployee(aqUserId: number): string | undefined;
  insertItem(item: Achievement, fingerprint: string, employeeId: string): void;
  getPendingEmployee(itemId: string): number | undefined;
  insertPending(itemId: string, aqUserId: number): void;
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
): Receipt {
  const fingerprint = authenticateBatch(request, policy, now);
  const { batchId, items } = parseBatch(request.body);
  const validated = items.map(item => validateItem(item, policy.origin));
  return store.transact(policy.connectionId, transaction => {
    const existing = transaction.getReceipt(batchId);
    if (existing) {
      if (existing.fingerprint !== fingerprint) throw new AqBatchConflict();
      return existing.receipt;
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
      // Keep only the source identity needed for reconciliation, not the rejected item body.
      const pendingEmployee = transaction.getPendingEmployee(item.itemId);
      if (pendingEmployee !== undefined && pendingEmployee !== item.employeeAqId) {
        rejected.push({ index, code: 'item_conflict' });
        return;
      }
      const employee = transaction.resolveEmployee(item.employeeAqId);
      if (employee === undefined) {
        if (pendingEmployee === undefined) transaction.insertPending(item.itemId, item.employeeAqId);
        rejected.push({ index, code: 'unknown_employee' });
        return;
      }
      transaction.insertItem(item, itemDigest, employee);
      if (pendingEmployee !== undefined) transaction.clearPending(item.itemId);
      accepted++;
    });
    const receipt: Receipt = {batchId, accepted, duplicate, rejected};
    transaction.insertReceipt(batchId, {fingerprint, receipt});
    return receipt;
  });
}
