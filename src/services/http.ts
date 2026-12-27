export class ApiError extends Error {
  constructor(public status: number, message: string, public code?: string) {
    super(message);
  }
}

// Cover both the response and its body. Older mobile browsers lack AbortSignal.any/timeout,
// and some browsers discard a custom abort reason once response headers have arrived.
export function withRequestDeadline<T>(ms: number, read: (signal: AbortSignal, progress?: () => void) => Promise<T>,
  parent?: AbortSignal, maxMs?: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (parent?.aborted) throw new DOMException('انتهى الطلب', 'AbortError');
    const controller = new AbortController();
    let settled = false;
    function finish() {
      if (settled) return false;
      settled = true;
      clearTimeout(timer);
      if (limit !== undefined) clearTimeout(limit);
      parent?.removeEventListener('abort', cancel);
      return true;
    }
    // A stalled transport may ignore abort. Release its caller independently
    // and keep both handlers attached to consume any late result.
    function stop(error: DOMException) {
      if (!finish()) return;
      controller.abort();
      reject(error);
    }
    const cancel = () => stop(new DOMException('انتهى الطلب', 'AbortError'));
    const expire = () => stop(new DOMException('انتهت مهلة الاتصال بالخادم', 'TimeoutError'));
    let timer = setTimeout(expire, ms);
    const limit = maxMs ? setTimeout(expire, maxMs) : undefined;
    const progress = maxMs ? () => {
      if (settled) return;
      clearTimeout(timer);
      timer = setTimeout(expire, ms);
    } : undefined;
    parent?.addEventListener('abort', cancel, { once: true });
    const fail = (error: unknown) => { if (finish()) reject(error); };
    try {
      read(controller.signal, progress).then(value => { if (finish()) resolve(value); }, fail);
    } catch (error) { fail(error); }
  });
}

type UnauthorizedHandler = () => void;
let onUnauthorized: UnauthorizedHandler | null = null;

/** Registered by the app shell so any 401 returns the user to the login screen. */
export function setUnauthorizedHandler(handler: UnauthorizedHandler | null) {
  onUnauthorized = handler;
}

let onPasswordChangeRequired: (() => void) | null = null;
/** Registered by the app shell: the server refuses work (403 PASSWORD_CHANGE_REQUIRED) until a temporary password is replaced. */
export function setPasswordChangeHandler(handler: (() => void) | null) {
  onPasswordChangeRequired = handler;
}

/**
 * fetch wrapper for the NRCS API: sends the CSRF header, parses JSON errors into
 * ApiError and signals session expiry.
 */
type ApiRequestInit = RequestInit & { json?: unknown; confirmationErrors?: boolean; onDownloadProgress?: () => void };

async function requestApi(url: string, init: ApiRequestInit) {
  const { confirmationErrors, json, onDownloadProgress, ...requestInit } = init;
  const headers = new Headers(init.headers);
  headers.set('X-NRCS-Client', 'web');
  let body = init.body;
  if (json !== undefined) {
    headers.set('Content-Type', 'application/json');
    body = JSON.stringify(json);
  }
  const res = await fetch(url, { ...requestInit, headers, body, credentials: 'same-origin' });
  const isJson = (res.headers.get('content-type') || '').includes('application/json');
  // Only opted-in successful snapshot reads may extend the idle deadline. Keep the platform's
  // streaming UTF-8 decoder and cancel the actual response body if the read stalls after headers.
  const content = isJson && res.ok && onDownloadProgress && res.body?.pipeThrough && typeof TransformStream !== 'undefined'
    ? new Response(res.body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, stream) {
        if (chunk.byteLength) onDownloadProgress();
        stream.enqueue(chunk);
      },
    }), { signal: requestInit.signal ?? undefined })) : res;
  const payload = isJson ? await content.json().catch(() => null) : null;

  if (!res.ok) {
    const confirmationFailure = confirmationErrors && ['/api/v1/db/confirm-operation', '/api/v1/db/backups/restore', '/api/v1/db/reset', '/api/v1/db/backups/download', '/api/v1/db/export'].includes(url) &&
      ['CONFIRMATION_INVALID', 'CONFIRMATION_REQUIRED', 'CONFIRMATION_AUTH_FAILED'].includes(payload?.code);
    if (res.status === 401 && !requestInit.signal?.aborted && onUnauthorized && !url.endsWith('/auth/login') && !confirmationFailure) onUnauthorized();
    if (res.status === 403 && !requestInit.signal?.aborted && payload?.code === 'PASSWORD_CHANGE_REQUIRED' && onPasswordChangeRequired) onPasswordChangeRequired();
    throw new ApiError(res.status, payload?.error || `HTTP ${res.status}`, payload?.code);
  }
  return { res, payload };
}

export async function apiFetch<T = any>(url: string, init: ApiRequestInit = {}): Promise<T> {
  return (await requestApi(url, init)).payload as T;
}

/** Reuse normal session and CSRF handling for bounded same-origin response streams. */
export async function streamApiResponse(url: string, init: ApiRequestInit = {}) {
  return (await requestApi(url, init)).res;
}

export async function downloadDatabaseFile(url: string, json: { fileName?: string; confirmationToken: string }) {
  const { res } = await requestApi(url, { method: 'POST', json, confirmationErrors: true });
  const disposition = res.headers.get('content-disposition') || '';
  const headerName = /(?:^|;)\s*filename\s*=\s*(?:"([A-Za-z0-9_.-]+)"|([A-Za-z0-9_.-]+))/i.exec(disposition);
  const fileName = headerName?.[1] ?? headerName?.[2] ?? json.fileName ?? 'newsroom.sqlite';
  return { blob: await res.blob(), fileName };
}

export async function downloadReportFile(url: string, json: unknown, fileName: string, signal?: AbortSignal) {
  const { res } = await requestApi(url, { method: 'POST', json, cache: 'no-store', signal });
  const blob = await res.blob();
  if (signal?.aborted) return;
  const objectUrl = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = objectUrl;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
}
