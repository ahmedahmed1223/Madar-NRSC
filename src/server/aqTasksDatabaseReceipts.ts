import { createHash } from 'node:crypto';
import { ENTITY_ID_PATTERN, SINGLETON_ID } from '../shared/collections';
import { stationsOf } from '../shared/stations';
import type { AqReceiptStore } from './aqTasksReceipts';
import type { NewsroomDatabase } from './db';

const prefix = 'aq-tasks.phase1.';
const identifier = (value: string) => ENTITY_ID_PATTERN.test(value) && value !== '.' && value !== '..';
const hash = (value: string) => createHash('sha256').update(value).digest('hex');

/** Staging only. Never infer the staff roster or production totals from submitted work. */
export function aqReceiptSummary(db: NewsroomDatabase, connectionId: string, stationId: string) {
  const namespace = prefix + hash(connectionId);
  if (db.getMeta(namespace + '.lock') !== stationId) return;
  const raw = db.getMeta(namespace + '.latest');
  if (!raw) return;
  const latest = JSON.parse(raw) as { batchId: string; at: string; accepted: number; duplicates: number; rejected: number;
    coverage?: { total: number; matched: number; remaining: number[]; reached: boolean } };
  const pending = new Set<number>();
  for (const { value } of db.listMetadataWithPrefix(namespace + '.pending.')) {
    const employee = JSON.parse(value)?.aqUserId;
    if (Number.isSafeInteger(employee)) pending.add(employee);
  }
  return { latest, unmatched: [...pending].sort((a, b) => a - b) };
}
type TrustedConnection = {
  /** Trusted per-connection configuration, never derived from an AQ batch. */
  connectionId: string;
  stationId: string;
  resolveConfirmedEmployee: (aqUserId: number) => string | undefined;
  agreedRoster?: readonly number[];
};

/** Unmounted Phase 1 staging only; this never writes to work-log collections. */
export function createAqDatabaseReceiptStore(db: NewsroomDatabase, config: TrustedConnection): AqReceiptStore {
  const { connectionId, stationId, resolveConfirmedEmployee } = config;
  const roster = config.agreedRoster?.slice();
  if (roster && (!roster.length || roster.length > 1000 || roster.some(id => !Number.isSafeInteger(id) || id < 1) ||
      new Set(roster).size !== roster.length)) throw new Error('aq_invalid_roster');
  if (!identifier(connectionId) || !identifier(stationId)) throw new Error('aq_invalid_storage_scope');
  const namespace = prefix + hash(connectionId);
  const key = (kind: 'item' | 'pending' | 'receipt', id: string) => namespace + '.' + kind + '.' + hash(id);
  return {
    transact(connection, process) {
      if (connection !== connectionId) throw new Error('aq_invalid_storage_scope');
      // The receipt must never be returned from a savepoint before the enclosing write commits.
      let ownTransaction = false;
      db.afterCommit(() => { ownTransaction = true; });
      if (!ownTransaction) throw new Error('aq_receipt_requires_outer_transaction');
      return db.transaction(() => {
        // Freeze station binding for a connection; a new station needs a new connection identity.
        const boundStation = db.lockMeta(namespace + '.lock', stationId);
        if (boundStation !== stationId) throw new Error('aq_invalid_storage_scope');
        if (!stationsOf(db.getRow('settings', SINGLETON_ID)?.d).some(station => station.id === stationId))
          throw new Error('aq_invalid_storage_scope');
        let open = true;
        const assertOpen = () => { if (!open) throw new Error('aq_receipt_transaction_closed'); };
        const read = <T>(entry: string): T | undefined => {
          assertOpen();
          const raw = db.getMeta(entry);
          return raw === null ? undefined : JSON.parse(raw) as T;
        };
        const write = (entry: string, value: unknown) => {
          assertOpen();
          db.setMeta(entry, JSON.stringify(value));
        };
        const resolveEmployee = (aqUserId: number) => {
          assertOpen();
          const id = resolveConfirmedEmployee(aqUserId);
          if (typeof id !== 'string' || !identifier(id)) return undefined;
          const employee = db.getRow('users', id)?.d;
          return employee?.id === id && employee.isActive === true && !employee.deletedAt &&
            employee.stationId === stationId ? id : undefined;
        };
        const insert = (entry: string, value: unknown) => {
          if (read(entry) !== undefined) throw new Error('aq_duplicate_storage_key');
          write(entry, value);
        };
        try {
          const result = process({
            getReceipt: id => read(key('receipt', id)),
            getItemDigest: id => read<{ fingerprint: string }>(key('item', id))?.fingerprint,
            resolveEmployee,
            insertItem: (item, fingerprint, employeeId) => {
              if (resolveEmployee(item.employeeAqId) !== employeeId) throw new Error('aq_invalid_employee_scope');
              insert(key('item', item.itemId), { fingerprint, employeeId, stationId, item });
            },
            getPending: id => read<{ aqUserId: number; fingerprint?: string } | null>(key('pending', id)) ?? undefined,
            insertPending: (id, aqUserId, fingerprint) => insert(key('pending', id), { aqUserId, fingerprint }),
            // A reconciliation leaves a value-free marker, never the prior pending identity.
            clearPending: id => write(key('pending', id), null),
            insertReceipt: (id, receipt) => {
              insert(key('receipt', id), receipt);
              // Coverage comes from the agreed list, never just the people appearing in a batch.
              const mapped = roster?.map(source => ({ source, employee: resolveEmployee(source) }));
              const remaining = mapped?.filter(row => !row.employee || mapped.some(other =>
                row.source !== other.source && row.employee === other.employee)).map(row => row.source) ?? [];
              const matched = (roster?.length ?? 0) - remaining.length;
              write(namespace + '.latest', { batchId: id, at: new Date().toISOString(), accepted: receipt.receipt.accepted,
                ...(roster && { coverage: { total: roster.length, matched, remaining, reached: matched * 10 >= roster.length * 9 } }),
                duplicates: receipt.receipt.duplicate, rejected: receipt.receipt.rejected.length });
            },
          });
          if (result && (typeof result === 'object' || typeof result === 'function') && 'then' in result)
            throw new Error('aq_receipt_requires_synchronous_callback');
          return result;
        } finally { open = false; }
      });
    },
  };
}
