import type { MediaAsset } from '../types';
import { sharedTerminalEnabled } from './sharedTerminal';
import type { SyncOpResult } from '../shared/collections';
import { authClient } from './authClient';
import { dataStore } from './dataStore';
import {
  addFieldUpload, changeClaimedFieldUpload, changeFieldUpload, claimFieldUpload, keepFieldFile, listFieldUploads, MissingFieldFile,
  openFieldFile, readFieldUpload, releaseFieldUploadClaim, renewFieldUploadClaim, type FieldScope, type FieldUpload,
  type FieldUploadClaim, type FieldUploadContext,
} from './fieldUploadStore';
import { ApiError, apiFetch } from './http';
import { ACCEPTED_UPLOAD_TYPES, discardQueuedMedia, fieldUploadHeaders, mediaTypeForMime, uploadQueuedMedia } from './mediaUpload';
import { notify } from './notify';
import { storageClient } from './storageClient';

const watchers = new Set<(mode: 'entries' | 'progress') => void>();
let channel: BroadcastChannel | undefined;
const verifiedScopes = new Map<string, FieldScope>();
export const lastFieldScope = (userId: string) => verifiedScopes.get(userId);
let active: { claim: FieldUploadClaim; controller: AbortController; percent: number } | undefined;

const sameScope = (a: FieldScope, b: FieldScope) => a.dbId === b.dbId && a.userId === b.userId && a.stationId === b.stationId;
const scopeName = (scope: FieldScope) => JSON.stringify([scope.dbId, scope.userId]);

export function compareFieldUploads(a: FieldUpload, b: FieldUpload) {
  return Number(b.state === 'cancelled') - Number(a.state === 'cancelled')
    || Number(a.state === 'done') - Number(b.state === 'done')
    || Number(!!b.urgent) - Number(!!a.urgent) || a.createdAt.localeCompare(b.createdAt);
}

function updateLocal(mode: 'entries' | 'progress' = 'entries') { watchers.forEach(listener => listener(mode)); }
function updateAll() { updateLocal(); channel?.postMessage('queue-change'); }

export function observeFieldUploads(listener: (mode: 'entries' | 'progress') => void) {
  if (!channel && typeof BroadcastChannel !== 'undefined') {
    channel = new BroadcastChannel('madar-field-upload-v1');
    channel.onmessage = () => updateLocal();
  }
  watchers.add(listener);
  return () => { watchers.delete(listener); };
}

export function fieldUploadProgress(entry: FieldUpload) {
  return active?.claim.entry.queueId === entry.queueId && sameScope(entry, active.claim.entry) ? active.percent : undefined;
}

export async function verifyFieldScope(userId: string, signal?: AbortSignal): Promise<FieldScope> {
  const guard = AbortSignal.any([...(signal ? [signal] : []), AbortSignal.timeout(12_000)]);
  const me = await apiFetch<{ user: { id: string; stationId?: string } | null; mustChangePassword?: boolean }>('/api/v1/auth/me?optional=1', {
    signal: guard, cache: 'no-store',
  });
  if (me.user?.id !== userId || me.mustChangePassword) throw new ApiError(403, 'سجّل الدخول بحساب صاحب الملفات قبل استئناف الرفع.');
  const health = await apiFetch<{ dbId?: string }>('/api/health', { signal: guard, cache: 'no-store' });
  if (!health.dbId) throw new ApiError(403, 'تعذّر التحقق من قاعدة بيانات هذا الحساب.');
  const scope = { userId, dbId: health.dbId, stationId: me.user.stationId ?? null };
  verifiedScopes.set(userId, scope);
  return scope;
}

async function copyFile(entry: FieldUpload, file: File) {
  const copy = async () => {
    try {
      await keepFieldFile(entry, file);
    } finally {
      updateAll();
    }
  };
  if (navigator.locks) await navigator.locks.request('madar-field-copy-' + entry.queueId, copy);
  else await copy();
}

// Distinguish a file that was never queued from a failed copy with a recoverable queue entry.
export class FieldUploadQueueQuotaError extends Error {}

export async function queueFieldFile(scope: FieldScope, file: File, placement: Pick<FieldUpload, 'folderId' | 'context' | 'destination' | 'plannedStorage'>) {
  if (sharedTerminalEnabled()) throw new Error('طابور الرفع المحلي معطّل في هذه الجلسة. استخدم الرفع المباشر.');
  if (!globalThis.crypto?.subtle || typeof indexedDB === 'undefined') throw new Error('هذا المتصفح لا يتيح حفظ ملفات الرفع محليًا.');
  if (!file.size || !ACCEPTED_UPLOAD_TYPES.includes(file.type)) throw new Error('اختر ملفًا غير فارغ بنوع وسائط مدعوم.');
  const entry: FieldUpload = { ...scope, ...placement, queueId: crypto.randomUUID(), name: file.name,
    mimeType: file.type, size: file.size, createdAt: new Date().toISOString(), state: 'needs-file' };
  try {
    await addFieldUpload(entry);
  } catch (error) {
    if (error instanceof DOMException && error.name === 'QuotaExceededError') {
      throw new FieldUploadQueueQuotaError('Insufficient local storage for the queue entry', { cause: error });
    }
    throw error;
  }
  updateAll();
  void navigator.storage?.persist?.().catch(() => {});
  await copyFile(entry, file);
}

export const reselectFieldFile = copyFile;

export async function controlFieldUpload(entry: FieldUpload, action: 'pause' | 'resume' | 'clear-context' | 'cancel' | 'urgent' | 'normal') {
  const actedOn = await changeFieldUpload(entry, current => {
    if (action === 'urgent' || action === 'normal') return { ...current, urgent: action === 'urgent' };
    // Retain the lease until its sender stops, but fence all further replies from it.
    const sendLease = current.sendLease && { ...current.sendLease, stopped: true as const };
    if (action === 'cancel') return current.state === 'done' ? null : {
      ...current, state: 'cancelled', error: undefined, key: undefined, copying: undefined, sendLease,
    };
    if (action === 'pause' && current.state === 'waiting') return { ...current, state: 'paused', error: undefined, sendLease };
    if (action === 'clear-context' && current.state === 'error') {
      return { ...current, state: 'waiting', error: undefined, context: undefined, folderId: null };
    }
    if (action === 'resume' && (current.state === 'paused' || current.state === 'error')) {
      return { ...current, state: 'waiting', error: undefined };
    }
    return current;
  }, action === 'cancel');
  // Release the sender without cancelling the resumable session or removing its local chunks.
  if (action === 'urgent' && actedOn?.state === 'waiting' && active && active.percent < 99 &&
    !active.claim.entry.urgent && active.claim.entry.queueId !== entry.queueId && sameScope(entry, active.claim.entry)) {
    active.controller.abort();
  }
  if ((action === 'pause' && actedOn?.state === 'paused' || action === 'cancel') &&
      active?.claim.entry.queueId === entry.queueId && sameScope(entry, active.claim.entry)) {
    active.controller.abort();
  }
  updateAll();
}

function publishRecord(entry: FieldUpload, id: string, upload: NonNullable<FieldUpload['uploaded']>): MediaAsset {
  const title = upload.originalName.replace(/\.[^.]+$/, '') || upload.originalName;
  return {
    id, title, fileName: upload.originalName, originalName: upload.originalName, mediaType: mediaTypeForMime(upload.mimeType),
    mimeType: upload.mimeType, fileSizeBytes: upload.sizeBytes, url: upload.url, fileUrl: upload.url, createdAt: entry.createdAt,
    folderId: entry.folderId ?? null, tags: ['رفع ميداني'],
    ...(entry.context ? { relatedEntityType: entry.context.kind === 'news' ? 'NEWS' : 'TASK', relatedEntityId: entry.context.id } : {}),
  };
}

async function publishFieldAsset(entry: FieldUpload, upload: NonNullable<FieldUpload['uploaded']>, signal: AbortSignal) {
  const id = 'field-' + upload.id;
  const asset = publishRecord(entry, id, upload);
  const { results } = await apiFetch<{ results: SyncOpResult[] }>('/api/v1/data/sync', {
    json: { ops: [{ c: 'media', op: 'upsert', id, d: asset }] },
    method: 'POST', headers: fieldUploadHeaders(entry),
    signal: AbortSignal.any([signal, AbortSignal.timeout(30_000)]),
  });
  const result = results[0];
  if (result?.ok === true) return id;
  // A lost success response or a simultaneous tab may leave the same operation already committed.
  if (result?.ok === false && result.code === 'CONFLICT' && result.current?.d?.ownerId === entry.userId &&
    result.current.d.url === upload.url && !result.current.d.deletedAt) return id;
  throw new Error(result?.ok === false ? result.message : 'لم يؤكد الخادم تسجيل المادة في مكتبة الوسائط.');
}

function temporaryError(error: unknown) {
  return error instanceof TypeError || error instanceof DOMException && error.name === 'TimeoutError' ||
    error instanceof ApiError && (error.code === 'UPLOAD_PROGRESS_CHANGED' || [429, 502, 503, 504].includes(error.status));
}

async function sendFieldUpload(claim: FieldUploadClaim, parentSignal: AbortSignal) {
  const { entry } = claim;
  const controller = new AbortController();
  const signal = AbortSignal.any([controller.signal, parentSignal]);
  const sending = { claim, controller, percent: entry.uploaded ? 99 : 0 };
  active = sending;
  updateLocal('progress');
  const heartbeat = window.setInterval(() => {
    if (signal.aborted) return;
    void renewFieldUploadClaim(claim).then(current => {
      if (!current) controller.abort();
    }).catch(() => controller.abort());
  }, 10_000);
  try {
    let uploaded = entry.uploaded ?? await uploadQueuedMedia(openFieldFile(entry), entry, signal, percent => {
      if (active !== sending) return;
      const next = Math.min(99, percent);
      if (next !== sending.percent) {
        sending.percent = next;
        updateLocal('progress');
      }
    });
    if (!uploaded.storageLocation) {
      const location = await storageClient.locations(uploaded.id, AbortSignal.any([signal, AbortSignal.timeout(5_000)])).catch(() => undefined);
      if (location?.primary) uploaded = { ...uploaded, storageLocation: location.primary };
    }
    signal.throwIfAborted();
    const confirmed = await changeClaimedFieldUpload(claim, current => ({ ...current, uploaded }));
    if (!confirmed) return;
    signal.throwIfAborted();
    const assetId = await publishFieldAsset(confirmed, uploaded, signal);
    signal.throwIfAborted();
    const complete = await changeClaimedFieldUpload(claim, current => ({
      ...current, assetId, state: 'done', error: undefined, key: undefined, sendLease: undefined,
    }), true);
    if (complete) {
      notify({ type: 'success', message: 'وصلت إلى مكتبة الوسائط «' + entry.name + '».' });
      void dataStore.loadReferences('media', [assetId]).catch(() => {});
    }
  } catch (error) {
    if (signal.aborted) return;
    if (error instanceof MissingFieldFile) {
      await changeClaimedFieldUpload(claim, current => ({ ...current, key: undefined, state: 'needs-file', error: error.message }));
      return;
    }
    const retry = temporaryError(error);
    const updated = await changeClaimedFieldUpload(claim, current => ({
      ...current, state: retry ? 'waiting' : 'error',
      error: retry ? error instanceof ApiError && error.code === 'UPLOAD_PROGRESS_CHANGED'
        ? 'يجري التحقق من آخر جزء مؤكد قبل استكمال الرفع.'
        : 'تعذّر الاتصال أثناء الرفع. سيستأنف مدار المحاولة تلقائيًا.'
        : error instanceof Error ? error.message : 'تعذّر رفع الملف.',
    }));
    if (retry && updated) throw error;
  } finally {
    window.clearInterval(heartbeat);
    if (active === sending) active = undefined;
  }
}

export function startFieldUploads(userId: string) {
  const controller = new AbortController();
  let working = false;
  let timer: number | undefined;
  let delay = 5_000;
  let nextAllowed = 0;
  let requested = false;
  const schedule = (ms: number) => {
    if (controller.signal.aborted) return;
    window.clearTimeout(timer);
    timer = window.setTimeout(() => void run(), ms);
  };
  async function drain(scope: FieldScope, underWebLock: boolean) {
    let candidates = (await listFieldUploads(scope)).filter(row => row.state === 'waiting' || row.state === 'cancelled');
    candidates = candidates.sort(compareFieldUploads);
    let blocked = false;
    for (const candidate of candidates) {
      if (navigator.onLine === false || controller.signal.aborted || authClient.getSession()?.user.id !== userId) return blocked;
      const claim = await claimFieldUpload(candidate, underWebLock);
      if (!claim) { blocked = true; continue; }
      try {
        if (claim.entry.state === 'cancelled') {
          await discardQueuedMedia(claim.entry, AbortSignal.any([controller.signal, AbortSignal.timeout(12_000)]))
            .catch(error => { if (!(error instanceof ApiError && [403, 404].includes(error.status))) throw error; });
          await changeClaimedFieldUpload(claim, () => null);
        } else await sendFieldUpload(claim, controller.signal);
      } finally {
        await releaseFieldUploadClaim(claim);
        updateAll();
      }
      // Re-read priorities after each claim, including an interrupted large upload.
      if (candidate.state === 'waiting') break;
    }
    return blocked;
  }
  async function run() {
    if (working || navigator.onLine === false || document.visibilityState === 'hidden' ||
      controller.signal.aborted || authClient.getSession()?.user.id !== userId) return;
    if (Date.now() < nextAllowed) { schedule(nextAllowed - Date.now()); return; }
    working = true;
    requested = false;
    let retryIn: number | undefined;
    try {
      // The same user may reconnect to a different database. An empty cached queue must
      // not hide the active database's uploads; verify before every drain decision.
      const scope = await verifyFieldScope(userId, controller.signal);
      const candidates = (await listFieldUploads(scope)).filter(row => row.state === 'waiting' || row.state === 'cancelled');
      if (!candidates.length) return;
      if (navigator.locks) {
        await navigator.locks.request('madar-field-send-' + scopeName(scope),
          { ifAvailable: true }, async (lock) => {
            if (lock && !controller.signal.aborted) {
              if (await drain(scope, true)) retryIn = 5_000;
            } else retryIn = 5_000;
          });
      } else if (await drain(scope, false)) retryIn = 5_000;
      delay = 5_000;
    } catch {
      retryIn = delay;
      nextAllowed = Date.now() + delay;
      delay = Math.min(delay * 2, 60_000);
    } finally {
      working = false;
      if (retryIn !== undefined) schedule(retryIn);
      else if (requested) schedule(0);
    }
  }
  const reconnect = () => { nextAllowed = 0; schedule(0); };
  const disconnect = () => active?.controller.abort();
  const unsubscribe = observeFieldUploads(mode => {
    if (mode !== 'entries') return;
    const sending = active;
    if (sending?.claim.entry.userId === userId) {
      void readFieldUpload(sending.claim.entry).then(current => {
        if (active === sending && (!current || current.state !== 'waiting' || current.sendLease?.stopped)) {
          sending.controller.abort();
        }
      }).catch(() => {});
    }
    if (working) requested = true;
    else schedule(0);
  });
  window.addEventListener('online', reconnect);
  window.addEventListener('offline', disconnect);
  document.addEventListener('visibilitychange', reconnect);
  schedule(0);
  return () => {
    controller.abort();
    window.clearTimeout(timer);
    window.removeEventListener('online', reconnect);
    window.removeEventListener('offline', disconnect);
    document.removeEventListener('visibilitychange', reconnect);
    unsubscribe();
  };
}
