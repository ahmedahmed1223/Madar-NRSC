import type { CloudProviderId, MediaStoragePlace } from '../shared/storage';
import type { MediaType } from '../types';
import { apiFetch, ApiError } from './http';

export interface UploadedFile {
  id: string;
  url: string;
  mimeType: string;
  sizeBytes: number;
  originalName: string;
  storageLocation?: MediaStoragePlace;
}

export interface UploadStorageChoice { id: string; folder: string; binding?: string; organizeByDate?: boolean }

/** A destination-relative path. Only the optional outer separators are cosmetic. */
export function mediaUploadFolder(value: string): string | undefined {
  if (!value || value === '/') return '';
  const folder = value.replace(/^\//, '').replace(/\/$/, '');
  if (folder.length > 1024 || /[\\:\u0000-\u001f]/.test(folder) ||
      folder.split('/').some(part => !part || part === '.' || part === '..')) return;
  return folder;
}

/** Only an explicit refusal before storage lets the user switch destinations with the same file. */
export function canCorrectUploadFolder(error: unknown): boolean {
  return error instanceof ApiError && (error.code === 'STORAGE_FOLDER_WRITE_DENIED' ||
    error.code === 'STORAGE_FOLDER_PREPARE_FAILED' || error.code === 'UPLOAD_FOLDER_INVALID');
}

const RESUMABLE_ENDPOINT = '/api/v1/media/resumable';
const RESUMABLE_MIN_BYTES = 8 * 1024 * 1024;
interface ResumeState { scope: string; key?: string; id?: string; awaitingReceipt?: boolean }
const resumeStates = new WeakMap<ResumableMediaSource, ResumeState>();
const receiptPrefix = 'receipt:';
function rememberResume(state: ResumeState, id?: string, awaitingReceipt = false) {
  state.id = id;
  state.awaitingReceipt = awaitingReceipt;
  const key = state.key;
  if (!key) return;
  try {
    if (id) sessionStorage.setItem(key, awaitingReceipt ? receiptPrefix + id : id);
    else sessionStorage.removeItem(key);
  } catch { /* The upload can still resume while the file is open. */ }
}

export async function discardMediaUpload(file: File): Promise<void> {
  const state = resumeStates.get(file);
  if (!state?.id) return;
  const id = state.id;
  rememberResume(state);
  try { await apiFetch(`${RESUMABLE_ENDPOINT}/${encodeURIComponent(id)}`, { method: 'DELETE' }); }
  catch { /* Interrupted staging expires automatically. */ }
}

interface UploadCursor { id: string; offset: number; chunkBytes: number; completed?: UploadedFile }

export interface ResumableMediaSource {
  name: string;
  type: string;
  size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
}

async function resumeMediaFile(file: ResumableMediaSource, signal: AbortSignal, onProgress?: (percent: number) => void, headers?: Record<string, string>, destination?: UploadStorageChoice, clientUploadId?: string, registerInLibrary?: boolean | 'catalog', key?: string): Promise<UploadedFile> {
  let cursor: UploadCursor | undefined;
  const requestSignal = () => clientUploadId ? AbortSignal.any([signal, AbortSignal.timeout(90_000)]) : signal;
  // A server cursor owns a destination. Reusing the same File for another folder,
  // account or upload mode must never complete the previous request there.
  const scope = key ?? JSON.stringify([headers, destination, clientUploadId, registerInLibrary]);
  const previous = resumeStates.get(file);
  const state: ResumeState = previous?.scope === scope ? previous : { scope, key };
  resumeStates.set(file, state);
  if (key && !state.id) {
    try {
      const saved = sessionStorage.getItem(key) ?? undefined;
      state.awaitingReceipt = saved?.startsWith(receiptPrefix) === true;
      state.id = state.awaitingReceipt ? saved?.slice(receiptPrefix.length) : saved;
    }
    catch { /* The in-memory cursor is still usable in private browsing. */ }
  }
  const known = state.id;
  if (known) {
    try {
      cursor = (await apiFetch<{ data: UploadCursor }>(`${RESUMABLE_ENDPOINT}/${encodeURIComponent(known)}`, { signal: requestSignal(), headers, cache: 'no-store' })).data;
    } catch (error) {
      if (!(error instanceof ApiError) || error.status !== 404) throw error;
      // A missing receipt can mean that access changed after the provider saved
      // the file. Do not silently allocate a new upload for the same transfer.
      if (state.awaitingReceipt) throw new Error('لم يتأكّد حفظ الملف. راجع مجلد الوجهة قبل إلغاء المحاولة وبدء رفع جديد.');
      rememberResume(state);
    }
  }
  if (!cursor) {
    cursor = (await apiFetch<{ data: UploadCursor }>(RESUMABLE_ENDPOINT, {
      method: 'POST', signal: requestSignal(), headers, json: { name: file.name, mimeType: file.type, size: file.size, destination, clientUploadId, registerInLibrary },
    })).data;
    rememberResume(state, cursor.id);
  }
  if (cursor.completed) {
    rememberResume(state);
    onProgress?.(100);
    return cursor.completed;
  }
  const { id, chunkBytes } = cursor;
  let offset = cursor.offset;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > file.size || !Number.isSafeInteger(chunkBytes) || chunkBytes < 1 || chunkBytes > 2 * 1024 * 1024) throw new Error('موضع الرفع غير صالح');
  const target = `${RESUMABLE_ENDPOINT}/${encodeURIComponent(id)}`;
  onProgress?.(Math.min(99, Math.floor(offset * 100 / file.size)));
  while (offset < file.size) {
    signal.throwIfAborted();
    const end = Math.min(offset + chunkBytes, file.size);
    const bytes = await file.slice(offset, end).arrayBuffer();
    const hash = await crypto.subtle.digest('SHA-256', bytes);
    const checksum = Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
    const confirmation = await apiFetch<{ data: { offset: number } }>(target, {
      method: 'PUT', signal: requestSignal(), body: bytes, headers: { ...headers, 'Content-Type': 'application/octet-stream', 'X-Upload-Offset': String(offset), 'X-Upload-Sha256': checksum },
    });
    if (confirmation.data.offset !== end) throw new Error('لم يؤكد الخادم جزء الرفع كاملاً. أعد المحاولة.');
    offset = end;
    onProgress?.(Math.min(99, Math.floor(offset * 100 / file.size)));
  }
  // Queued field transfers already have a stable server identity (clientUploadId).
  if (!clientUploadId) rememberResume(state, id, true);
  const { data } = await apiFetch<{ data: UploadedFile }>(`${target}/complete`, { method: 'POST', signal: requestSignal(), headers })
    .catch(error => {
      if (canCorrectUploadFolder(error)) rememberResume(state, id);
      throw error;
    });
  rememberResume(state);
  onProgress?.(100);
  return data;
}

export function uploadQueuedMedia(file: ResumableMediaSource, scope: { queueId: string; userId: string; stationId?: string | null; dbId?: string; destination?: UploadStorageChoice }, signal: AbortSignal, onProgress?: (percent: number) => void) {
  if (!globalThis.crypto?.subtle) throw new Error('الرفع الميداني يتطلب اتصال HTTPS');
  return resumeMediaFile(file, signal, onProgress, fieldUploadHeaders(scope), scope.destination, scope.queueId);
}

export function fieldUploadHeaders(scope: { userId: string; dbId?: string; stationId?: string | null }): Record<string, string> {
  return { 'X-Madar-Upload-Owner': encodeURIComponent(scope.userId),
    ...(scope.stationId !== undefined && { 'X-Madar-Upload-Station': encodeURIComponent(scope.stationId ?? '') }),
    ...(scope.dbId ? { 'X-Madar-Upload-Database': encodeURIComponent(scope.dbId) } : {}) };
}

export async function discardQueuedMedia(scope: { queueId: string; userId: string; dbId: string; stationId?: string | null }, signal: AbortSignal) {
  await apiFetch(RESUMABLE_ENDPOINT + '/pending/' + encodeURIComponent(scope.queueId), {
    method: 'DELETE', signal, headers: fieldUploadHeaders(scope),
  });
}

export async function uploadDestinationFile(file: File, destination: UploadStorageChoice, userId: string, signal: AbortSignal, onProgress: (percent: number) => void, registerInLibrary: boolean | 'catalog' = false) {
  if (!globalThis.crypto?.subtle) throw new Error('استخدم اتصال HTTPS لاستكمال رفع الملفات');
  const folder = mediaUploadFolder(destination.folder);
  if (folder === undefined) throw new ApiError(400, 'راجع مسار المجلد داخل الوجهة.', 'UPLOAD_FOLDER_INVALID');
  destination = { ...destination, folder };
  const input = new Blob([JSON.stringify([userId, destination, file.name, file.type, file.size, file.lastModified, ...(registerInLibrary ? [registerInLibrary === 'catalog' ? 'catalog' : 'library'] : [])]),
    file.slice(0, 64 * 1024), file.slice(Math.max(0, file.size - 64 * 1024))]);
  const hash = await crypto.subtle.digest('SHA-256', await input.arrayBuffer());
  const key = 'madar.storage.upload.' + Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
  return resumeMediaFile(file, signal, onProgress, undefined, destination, undefined, registerInLibrary, key);
}

export const ACCEPTED_UPLOAD_TYPES = [
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'video/mp4',
  'video/webm',
  'video/quicktime',
  'audio/mpeg',
  'audio/wav',
  'audio/x-wav',
  'audio/ogg',
  'audio/aac',
  'audio/mp4',
  'audio/x-m4a',
  'application/pdf',
];

/** The file picker can be overridden, and folder drops may omit the MIME type. */
export function unsupportedMediaDocument(file: Pick<File, 'type' | 'name'>): string {
  if (ACCEPTED_UPLOAD_TYPES.includes(file.type)) return '';
  const wordDocument = file.type === 'application/msword' ||
    file.type === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    /\.docx?$/i.test(file.name);
  return wordDocument ? 'الوثائق المدعومة بصيغة PDF فقط.' : '';
}

export function mediaTypeForMime(mime: string): MediaType {
  if (mime.startsWith('image/')) return 'IMAGE';
  if (mime.startsWith('video/')) return 'VIDEO';
  if (mime.startsWith('audio/')) return 'AUDIO';
  return 'DOCUMENT';
}

/** Streams a file to the media library (XHR so the UI can show upload progress). */
export function uploadMediaFile(file: File, onProgress?: (percent: number) => void, opts: { keepInSharedFolder?: boolean; cloudTargets?: CloudProviderId[] } = {}): { promise: Promise<UploadedFile>; abort: () => void } {
  const headers: Record<string, string> = {};
  if (opts.keepInSharedFolder) headers['X-Storage-Share'] = '1';
  if (opts.cloudTargets) headers['X-Storage-Cloud-Targets'] = opts.cloudTargets.join(',') || 'none';
  if (file.size >= RESUMABLE_MIN_BYTES && !!globalThis.crypto?.subtle && ACCEPTED_UPLOAD_TYPES.includes(file.type)) {
    const controller = new AbortController();
    const promise = resumeMediaFile(file, controller.signal, onProgress, headers).catch(error => {
      if (controller.signal.aborted) throw new Error('تم إيقاف الرفع. يمكنك إعادة المحاولة من آخر جزء أكده الخادم.');
      if (error instanceof TypeError) throw new Error('انقطع الاتصال أثناء الرفع. أعد المحاولة للمتابعة من آخر جزء مؤكّد.');
      throw error;
    });
    return { promise, abort: () => controller.abort() };
  }
  // The server honours the shared-folder copy only for colleagues on the station's network.
  return uploadFile<UploadedFile>('/api/v1/media/upload', file, onProgress, headers);
}

/** Real length of an audio/video file in whole seconds, read in the browser (null when unknown). */
export function readMediaDuration(file: File): Promise<number | null> {
  if (!/^(video|audio)\//.test(file.type) || typeof document === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const el = document.createElement(file.type.startsWith('video/') ? 'video' : 'audio');
    const url = URL.createObjectURL(file);
    const done = (value: number | null) => {
      URL.revokeObjectURL(url);
      el.removeAttribute('src');
      resolve(value);
    };
    const timer = window.setTimeout(() => done(null), 8000);
    el.preload = 'metadata';
    el.onloadedmetadata = () => {
      window.clearTimeout(timer);
      done(Number.isFinite(el.duration) && el.duration > 0 ? Math.max(1, Math.round(el.duration)) : null);
    };
    el.onerror = () => {
      window.clearTimeout(timer);
      done(null);
    };
    el.src = url;
  });
}

/** Streams a file to the server and resolves with what the endpoint answers. */
export function uploadFile<T>(url: string, file: File, onProgress?: (percent: number) => void, extraHeaders?: Record<string, string>): { promise: Promise<T>; abort: () => void } {
  const xhr = new XMLHttpRequest();
  const promise = new Promise<T>((resolve, reject) => {
    xhr.open('POST', url);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-NRCS-Client', 'web');
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream');
    xhr.setRequestHeader('X-File-Name', encodeURIComponent(file.name));
    for (const [name, value] of Object.entries(extraHeaders || {})) xhr.setRequestHeader(name, value);
    xhr.upload.onprogress = (e) => {
      if (e.lengthComputable && e.total > 0) onProgress?.(Math.min(100, Math.floor((e.loaded / e.total) * 100)));
    };
    xhr.onload = () => {
      let body: any = null;
      try {
        body = JSON.parse(xhr.responseText);
      } catch {
        // non-JSON error page
      }
      if (xhr.status >= 200 && xhr.status < 300 && body?.data) resolve(body.data as T);
      else reject(new Error(body?.error || `فشل رفع الملف (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('تعذر الاتصال بالخادم أثناء رفع الملف'));
    xhr.onabort = () => reject(new Error('تم إلغاء الرفع'));
    xhr.send(file);
  });
  return { promise, abort: () => xhr.abort() };
}
