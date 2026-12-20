import { isCollectionName, type SyncOp } from '../shared/collections';

export interface SyncScope {
  userId: string;
  dbId: string;
  memoryOnly?: boolean;
}

export interface OutboxEntry {
  token: string;
  op: SyncOp;
  predecessorToken?: string;
}

export type OutboxAcknowledgement = Pick<SyncOp, 'c' | 'id'> & (
  | { ok: true; baseV?: number }
  | { ok: false }
);

export interface OutboxSnapshot {
  entries: OutboxEntry[];
  receipts: Map<string, boolean>;
}

export const syncScopeKey = (scope: SyncScope) => JSON.stringify([scope.userId, scope.dbId]);

const DATABASE = 'madar-data-sync';
const STORE = 'outbox';
const LEGACY_KEY = 'nrcs_pending_sync_v3';
const RECEIPT_TTL_MS = 10 * 60_000;
const RECEIPT_LIMIT = 400;
const LEGACY_IMPORT_LIMIT = 32;

type ScopeRecord = {
  entries: OutboxEntry[];
  receipts?: { token: string; ok: boolean; expiresAt: number }[];
  lease?: { token: string; expiresAt: number };
};
type ImportRecord = { fingerprints: string[] };
// Unsent work can survive a forced sign-in in the same tab, scoped to the
// original user and database. Never migrate or overwrite a private-device queue.
const temporaryQueues = new Map<string, ScopeRecord>();

async function transact<T>(run: (store: IDBObjectStore, result: (value: T) => void) => void): Promise<T> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DATABASE, 1);
    let blocked = false;
    request.onupgradeneeded = () => request.result.createObjectStore(STORE);
    request.onblocked = () => { blocked = true; reject(new Error('Outbox database is blocked')); };
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      if (blocked) request.result.close();
      else resolve(request.result);
    };
  });
  try {
    return await new Promise<T>((resolve, reject) => {
      const transaction = db.transaction(STORE, 'readwrite', { durability: 'strict' });
      let answer: T;
      transaction.oncomplete = () => resolve(answer);
      transaction.onabort = () => reject(transaction.error ?? new Error('Outbox transaction aborted'));
      run(transaction.objectStore(STORE), value => { answer = value; });
    });
  } finally { db.close(); }
}

export const newOutboxToken = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), part => part.toString(16).padStart(8, '0')).join('');

type WriteRecord = { put(record: ScopeRecord, key: string): void };
function accessScope<T>(scope: SyncScope, run: (record: ScopeRecord, store: WriteRecord) => T) {
  if (scope.memoryOnly) {
    const record = temporaryQueues.get(syncScopeKey(scope)) ?? { entries: [] };
    return Promise.resolve(run(structuredClone(record), {
      put(next, key) {
        if (next.entries.length) temporaryQueues.set(key, structuredClone(next));
        else temporaryQueues.delete(key);
      },
    }));
  }
  return transact<T>((store, result) => {
    const request = store.get(syncScopeKey(scope));
    request.onsuccess = () => result(run(request.result ?? { entries: [] }, store));
  });
}

function unexpiredReceipts(record: ScopeRecord) {
  const now = Date.now();
  return (record.receipts ?? []).filter(receipt => receipt.expiresAt > now);
}

function snapshot(record: ScopeRecord): OutboxSnapshot {
  return { entries: record.entries, receipts: new Map(unexpiredReceipts(record).map(receipt => [receipt.token, receipt.ok])) };
}

export function loadOutbox(scope: SyncScope) {
  return accessScope(scope, snapshot);
}

export function updateOutbox(
  scope: SyncScope, additions: OutboxEntry[], updates: OutboxEntry[], removals: string[],
  acknowledgements: ReadonlyMap<string, OutboxAcknowledgement>,
) {
  return accessScope(scope, (record, store) => {
    const entries = new Map(record.entries.map(entry => [entry.token, entry]));
    for (const token of removals) entries.delete(token);
    for (const entry of updates) if (entries.has(entry.token)) entries.set(entry.token, entry);
    for (const entry of additions) entries.set(entry.token, entry);
    // The linked successor can be in another tab or still waiting to be replayed.
    for (const [token, entry] of entries) {
      const ack = entry.predecessorToken && acknowledgements.get(entry.predecessorToken);
      if (ack && ack.ok && ack.c === entry.op.c && ack.id === entry.op.id) {
        entries.set(token, { token, op: { ...entry.op, baseV: ack.baseV } });
      }
    }
    const receipts = new Map(unexpiredReceipts(record).map(receipt => [receipt.token, receipt]));
    const expiresAt = Date.now() + RECEIPT_TTL_MS;
    for (const [token, ack] of acknowledgements) receipts.set(token, { token, ok: ack.ok, expiresAt });
    store.put({ ...record, entries: [...entries.values()], receipts: [...receipts.values()].slice(-RECEIPT_LIMIT) }, syncScopeKey(scope));
  });
}

function legacySnapshots(userId: string) {
  const snapshots: { key: string; raw: string; ops: SyncOp[] }[] = [];
  for (const key of [LEGACY_KEY, LEGACY_KEY + ':' + userId]) {
    try {
      const raw = localStorage.getItem(key);
      if (!raw) continue;
      const saved = JSON.parse(raw);
      if (saved?.userId !== userId || !Array.isArray(saved.ops)) continue;
      const ops = saved.ops.filter((op: SyncOp) => op && isCollectionName(op.c) &&
        typeof op.id === 'string' && (op.op === 'delete' || (op.op === 'upsert' && op.c !== 'editLocks')));
      snapshots.push({ key, raw, ops });
    } catch {
      // Keep unreadable data untouched.
    }
  }
  return snapshots;
}

export async function migrateLegacyOutbox(scope: SyncScope) {
  if (scope.memoryOnly) return loadOutbox(scope);
  const snapshots = legacySnapshots(scope.userId);
  if (!snapshots.length) return loadOutbox(scope);
  if (!globalThis.crypto.subtle) throw new Error('Legacy outbox migration requires a secure context');
  const imports = await Promise.all(snapshots.map(async snapshot => {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot.raw));
    return { ...snapshot, fingerprint: Array.from(new Uint8Array(digest)).join(',') };
  }));
  const scopeKey = syncScopeKey(scope);
  const importKey = JSON.stringify([scope.userId]);
  const migrated = await transact<OutboxSnapshot>((store, result) => {
    const found = store.get(scopeKey);
    const seen = store.get(importKey);
    seen.onsuccess = () => {
      const record = (found.result ?? { entries: [] }) as ScopeRecord;
      const markers = (seen.result ?? { fingerprints: [] }) as ImportRecord;
      const fingerprints = new Set(markers.fingerprints.filter(value => /^(?:\d{1,3},){31}\d{1,3}$/.test(value)));
      const operations = new Set(record.entries.map(entry => JSON.stringify(entry.op)));
      const imported = new Map<string, SyncOp>();
      for (const item of imports) {
        if (fingerprints.has(item.fingerprint)) continue;
        fingerprints.add(item.fingerprint);
        // The account-specific queue was authoritative when both legacy copies had the same row.
        for (const op of item.ops) imported.set(JSON.stringify([op.c, op.id]), op);
      }
      for (const op of imported.values()) {
        if (operations.has(JSON.stringify(op))) continue;
        record.entries.push({ token: newOutboxToken(), op });
      }
      store.put(record, scopeKey);
      store.put({ fingerprints: [...fingerprints].slice(-LEGACY_IMPORT_LIMIT) } satisfies ImportRecord, importKey);
      result(snapshot(record));
    };
  });
  for (const { key, raw } of snapshots) {
    try {
      // Another tab of the previous version may have saved a new queue meanwhile.
      if (localStorage.getItem(key) === raw) localStorage.removeItem(key);
    } catch {
      // The import marker makes an eventual retry safe after a successful commit.
    }
  }
  return migrated;
}

export async function withOutboxLock<T>(scope: SyncScope, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T | undefined> {
  if (scope.memoryOnly) {
    signal?.throwIfAborted();
    return run();
  }
  if (navigator.locks) return navigator.locks.request('madar-sync:' + syncScopeKey(scope), { signal }, run);
  // Older or insecure browser contexts use a lease. The sync request has a shorter timeout.
  const token = newOutboxToken();
  const acquired = await accessScope(scope, (record, store) => {
    if (record.lease && record.lease.expiresAt > Date.now()) return false;
    store.put({ ...record, lease: { token, expiresAt: Date.now() + 60_000 } }, syncScopeKey(scope));
    return true;
  });
  if (!acquired) return undefined;
  try {
    signal?.throwIfAborted();
    return await run();
  } finally {
    await accessScope(scope, (record, store) => {
      if (record.lease?.token !== token) return;
      delete record.lease;
      store.put(record, syncScopeKey(scope));
    });
  }
}
