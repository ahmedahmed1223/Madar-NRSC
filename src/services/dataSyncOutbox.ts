import { isCollectionName, type SyncOp } from '../shared/collections';

export interface SyncScope {
  userId: string;
  dbId: string;
}

export interface OutboxEntry {
  token: string;
  op: SyncOp;
}

export const syncScopeKey = (scope: SyncScope) => JSON.stringify([scope.userId, scope.dbId]);

const DATABASE = 'madar-data-sync';
const STORE = 'outbox';
const LEGACY_KEY = 'nrcs_pending_sync_v3';

type ScopeRecord = {
  entries: OutboxEntry[];
  lease?: { token: string; expiresAt: number };
};
type ImportRecord = { fingerprints: string[] };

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

function accessScope<T>(scope: SyncScope, run: (record: ScopeRecord, store: IDBObjectStore) => T) {
  return transact<T>((store, result) => {
    const request = store.get(syncScopeKey(scope));
    request.onsuccess = () => result(run(request.result ?? { entries: [] }, store));
  });
}

export function loadOutbox(scope: SyncScope) {
  return accessScope(scope, record => record.entries);
}

export function updateOutbox(scope: SyncScope, additions: OutboxEntry[], updates: OutboxEntry[], removals: string[]) {
  return accessScope(scope, (record, store) => {
    const entries = new Map(record.entries.map(entry => [entry.token, entry]));
    for (const token of removals) entries.delete(token);
    for (const entry of updates) if (entries.has(entry.token)) entries.set(entry.token, entry);
    for (const entry of additions) entries.set(entry.token, entry);
    store.put({ ...record, entries: [...entries.values()] }, syncScopeKey(scope));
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
  const snapshots = legacySnapshots(scope.userId);
  if (!snapshots.length) return loadOutbox(scope);
  const imports = await Promise.all(snapshots.map(async snapshot => {
    const fingerprint = globalThis.crypto.subtle
      ? Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(snapshot.raw)))).join(',')
      : snapshot.raw;
    return { ...snapshot, fingerprint };
  }));
  const scopeKey = syncScopeKey(scope);
  const importKey = JSON.stringify([scope.userId]);
  const entries = await transact<OutboxEntry[]>((store, result) => {
    const found = store.get(scopeKey);
    const seen = store.get(importKey);
    seen.onsuccess = () => {
      const record = (found.result ?? { entries: [] }) as ScopeRecord;
      const markers = (seen.result ?? { fingerprints: [] }) as ImportRecord;
      const fingerprints = new Set(markers.fingerprints);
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
      store.put({ fingerprints: [...fingerprints] } satisfies ImportRecord, importKey);
      result(record.entries);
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
  return entries;
}

export async function withOutboxLock<T>(scope: SyncScope, signal: AbortSignal | undefined, run: () => Promise<T>): Promise<T | undefined> {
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
