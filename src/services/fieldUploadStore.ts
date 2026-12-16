import type { MediaStoragePlace } from '../shared/storage';
import type { ResumableMediaSource, UploadedFile, UploadStorageChoice } from './mediaUpload';

export type FieldScope = { userId: string; dbId: string; stationId?: string | null };
export type FieldUploadContext = { kind: 'news' | 'task'; id: string; title: string };
export type FieldUploadState = 'needs-file' | 'waiting' | 'paused' | 'error' | 'done' | 'cancelled';

export interface FieldUpload extends FieldScope {
  urgent?: boolean;
  queueId: string;
  name: string;
  mimeType: string;
  size: number;
  createdAt: string;
  state: FieldUploadState;
  folderId?: string | null;
  context?: FieldUploadContext;
  destination?: UploadStorageChoice;
  plannedStorage?: MediaStoragePlace;
  key?: CryptoKey;
  fingerprint?: string;
  copying?: string;
  sendLease?: { token: string; expiresAt: number; underWebLock?: boolean; stopped?: true };
  uploaded?: UploadedFile;
  assetId?: string;
  error?: string;
}

interface StoredChunk { iv: Uint8Array<ArrayBuffer>; cipher: ArrayBuffer }

const CHUNK_BYTES = 2 * 1024 * 1024;
const SEND_LEASE_MS = 30_000;
const DB_NAME = 'madar-field-media-v1';
let opened: Promise<IDBDatabase> | undefined;

function database(): Promise<IDBDatabase> {
  if (!opened) opened = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(DB_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('entries');
      request.result.createObjectStore('chunks');
    };
    request.onsuccess = () => {
      request.result.onversionchange = () => { request.result.close(); opened = undefined; };
      resolve(request.result);
    };
    request.onerror = () => reject(request.error);
  }).catch(error => { opened = undefined; throw error; });
  return opened;
}

async function transact<T>(stores: string[], mode: IDBTransactionMode,
  use: (transaction: IDBTransaction, finish: (result: T) => void, run: (operation: () => void) => void) => void): Promise<T> {
  const db = await database();
  return new Promise<T>((resolve, reject) => {
    const transaction = db.transaction(stores, mode);
    let result: T;
    let failure: unknown;
    const run = (operation: () => void) => {
      try { operation(); }
      catch (error) {
        // Preserve the original storage error that IndexedDB would otherwise report as AbortError.
        failure = error;
        transaction.abort();
      }
    };
    transaction.oncomplete = () => resolve(result);
    transaction.onabort = () => reject(failure ?? transaction.error ?? new Error('تعذّر حفظ قائمة الرفع على الجهاز.'));
    run(() => use(transaction, value => { result = value; }, run));
  });
}

const prefix = ({ userId, dbId }: FieldScope) => JSON.stringify([dbId, userId]) + ':';
const entryKey = (entry: FieldUpload) => prefix(entry) + entry.queueId;
const prefixRange = (value: string) => IDBKeyRange.bound(value, value + '\uffff');
const chunkKey = (entry: FieldUpload, index: number) => entryKey(entry) + ':' + index;
const chunkRange = (entry: FieldUpload) => prefixRange(entryKey(entry) + ':');
const aad = (entry: FieldUpload, index: number) => new TextEncoder().encode(chunkKey(entry, index));

export function listFieldUploads(scope: FieldScope) {
  return transact<FieldUpload[]>(['entries'], 'readonly', (tx, finish) => {
    const request = tx.objectStore('entries').getAll(prefixRange(prefix(scope)));
    // Keep existing IndexedDB keys because they also authenticate encrypted chunks.
    request.onsuccess = () => finish((request.result as FieldUpload[]).filter(row =>
      row.stationId === undefined || row.stationId === scope.stationId));
  });
}

export function readFieldUpload(entry: FieldUpload) {
  return transact<FieldUpload | undefined>(['entries'], 'readonly', (tx, finish) => {
    const request = tx.objectStore('entries').get(entryKey(entry));
    request.onsuccess = () => finish(request.result as FieldUpload | undefined);
  });
}

export function addFieldUpload(entry: FieldUpload) {
  return transact<void>(['entries'], 'readwrite', (tx, finish) => {
    tx.objectStore('entries').add(entry, entryKey(entry));
    finish(undefined);
  });
}

/** A single IndexedDB transaction keeps the last user's action ahead of a delayed network reply. */
export function changeFieldUpload(entry: FieldUpload, change: (current: FieldUpload) => FieldUpload | null,
  clearFile = false, matches?: (current: FieldUpload) => boolean) {
  return transact<FieldUpload | null>(['entries', 'chunks'], 'readwrite', (tx, finish, run) => {
    const records = tx.objectStore('entries');
    const key = entryKey(entry);
    const request = records.get(key);
    request.onsuccess = () => run(() => {
      const current = request.result as FieldUpload | undefined;
      if (!current || (matches && !matches(current))) { finish(null); return; }
      const next = change(current);
      if (next === current) { finish(current); return; }
      if (clearFile || !next) tx.objectStore('chunks').delete(chunkRange(entry));
      if (!next) records.delete(key);
      else records.put(next, key);
      finish(next);
    });
  });
}

export type FieldUploadClaim = { entry: FieldUpload; token: string };

export async function claimFieldUpload(entry: FieldUpload, underWebLock: boolean): Promise<FieldUploadClaim | null> {
  const token = crypto.randomUUID();
  const claimed = await changeFieldUpload(entry, current => ({
    ...current, sendLease: { token, expiresAt: Date.now() + SEND_LEASE_MS, underWebLock },
  }), false, current => current.state === entry.state &&
    (current.state === 'waiting' || current.state === 'cancelled') &&
    // Reacquiring the same scoped browser lock means its former holder has already stopped.
    // A lease from the IndexedDB-only path must still expire or be released.
    (!current.sendLease || current.sendLease.expiresAt <= Date.now() ||
      (underWebLock && current.sendLease.underWebLock === true)));
  return claimed ? { entry: claimed, token } : null;
}

export function changeClaimedFieldUpload(claim: FieldUploadClaim, change: (current: FieldUpload) => FieldUpload | null,
  clearFile = false) {
  return changeFieldUpload(claim.entry, change, clearFile, current =>
    current.state === claim.entry.state && current.sendLease?.token === claim.token &&
    !current.sendLease.stopped && current.sendLease.expiresAt > Date.now());
}

export function renewFieldUploadClaim(claim: FieldUploadClaim) {
  return changeClaimedFieldUpload(claim, current => ({
    ...current, sendLease: { token: claim.token, expiresAt: Date.now() + SEND_LEASE_MS,
      underWebLock: current.sendLease?.underWebLock },
  }));
}

export function releaseFieldUploadClaim(claim: FieldUploadClaim) {
  return changeFieldUpload(claim.entry, current => ({ ...current, sendLease: undefined }), false,
    current => current.sendLease?.token === claim.token);
}

const ownsCopy = (entry: FieldUpload | undefined, copying: string) => entry?.state === 'needs-file' && entry.copying === copying;

function writeFieldChunk(entry: FieldUpload, copying: string, index: number, chunk: StoredChunk) {
  return transact<boolean>(['entries', 'chunks'], 'readwrite', (tx, finish, run) => {
    const request = tx.objectStore('entries').get(entryKey(entry));
    request.onsuccess = () => run(() => {
      const current = request.result as FieldUpload | undefined;
      // Cancellation and a newer copy both invalidate a delayed encryption result.
      if (!ownsCopy(current, copying)) { finish(false); return; }
      tx.objectStore('chunks').put(chunk, chunkKey(entry, index));
      finish(true);
    });
  });
}

export async function keepFieldFile(entry: FieldUpload, file: File) {
  const copying = crypto.randomUUID();
  const started = await changeFieldUpload(entry, current => current.state === 'needs-file'
    ? { ...current, key: undefined, error: undefined, copying }
    : current, true);
  if (!started || !ownsCopy(started, copying)) return;
  try {
    if (file.name !== started.name || file.type !== started.mimeType || file.size !== started.size) {
      throw new Error('اختر الملف الأصلي المطابق للاسم والنوع والحجم.');
    }
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    const hashes = new Uint8Array(Math.ceil(file.size / CHUNK_BYTES) * 32);
    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
      const index = offset / CHUNK_BYTES;
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const clear = await file.slice(offset, offset + CHUNK_BYTES).arrayBuffer();
      const digest = await crypto.subtle.digest('SHA-256', clear);
      hashes.set(new Uint8Array(digest), index * 32);
      const cipher = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: aad(entry, index) }, key, clear);
      if (!await writeFieldChunk(entry, copying, index, { iv, cipher })) return;
    }
    const digest = await crypto.subtle.digest('SHA-256', hashes);
    const fingerprint = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    if (started.fingerprint && started.fingerprint !== fingerprint) throw new Error('محتوى الملف مختلف. اختر النسخة الأصلية للمتابعة.');
    await changeFieldUpload(entry, current => ownsCopy(current, copying)
      ? { ...current, copying: undefined, state: 'waiting', key, fingerprint }
      : current);
  } catch (error) {
    const quota = error instanceof DOMException && ['QuotaExceededError', 'UnknownError'].includes(error.name);
    const message = quota ? 'مساحة الجهاز غير كافية. احتفظ بالملف الأصلي، وحرّر مساحة ثم أعد اختياره.'
      : error instanceof Error ? error.message : 'تعذّر حفظ الملف. احتفظ بالأصل وأعد اختياره.';
    let owned = false;
    await changeFieldUpload(entry, current => {
      if (!ownsCopy(current, copying)) return current;
      owned = true;
      return { ...current, copying: undefined, error: message };
    }, true);
    if (owned) throw error;
  }
}

export class MissingFieldFile extends Error {
  constructor() { super('لم يعد الملف متاحًا على هذا الجهاز. اختر الملف الأصلي لإضافته مجددًا.'); }
}

export function openFieldFile(entry: FieldUpload): ResumableMediaSource {
  const key = entry.key;
  if (!key) throw new MissingFieldFile();
  async function read(start: number, end: number) {
    const bytes = new Uint8Array(end - start);
    let written = 0;
    for (let offset = start; offset < end;) {
      const index = Math.floor(offset / CHUNK_BYTES);
      const inner = offset % CHUNK_BYTES;
      const chunk = await transact<StoredChunk | undefined>(['chunks'], 'readonly', (tx, finish) => {
        const request = tx.objectStore('chunks').get(chunkKey(entry, index));
        request.onsuccess = () => finish(request.result as StoredChunk | undefined);
      });
      if (!chunk) throw new MissingFieldFile();
      const clear = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: chunk.iv, additionalData: aad(entry, index) }, key, chunk.cipher)
        .catch(() => { throw new MissingFieldFile(); });
      const length = Math.min(end - offset, clear.byteLength - inner);
      if (length <= 0) throw new MissingFieldFile();
      bytes.set(new Uint8Array(clear, inner, length), written);
      written += length;
      offset += length;
    }
    return bytes.buffer;
  }
  return {
    name: entry.name, size: entry.size, type: entry.mimeType,
    slice: (start, end) => ({ arrayBuffer: () => read(start, end) }),
  };
}
