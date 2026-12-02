import { ApiError, apiFetch } from '../../services/http';
import { bridgePath } from './cgApi';

interface BroadcastCapture {
  id: string;
  state: 'pending' | 'ready' | 'failed';
  kind: 'photo';
  source: string;
  completedAt: number;
  expiresAt: number;
  captureReceipt?: string;
}

export class CaptureExpired extends Error {}

function waitForCapture(signal: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, 900);
    function cancel() {
      window.clearTimeout(timer);
      reject(signal.reason);
    }
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}

export async function captureBroadcastPhoto(stationId: string, signal: AbortSignal) {
  const path = bridgePath(stationId, '/output/captures');
  const options = { signal, cache: 'no-store' } as const;
  const created = await apiFetch<BroadcastCapture>(path, { ...options, method: 'POST' });
  if (!created?.id) throw new Error('لم يُعد الجسر معرّف الالتقاط.');
  const statusPath = path + '/' + encodeURIComponent(created.id);
  const headers = created.captureReceipt ? { 'X-NRCS-Capture': created.captureReceipt } : undefined;
  let capture = created;

  try {
    while (capture.state === 'pending') {
      await waitForCapture(signal);
      capture = await apiFetch<BroadcastCapture>(statusPath, { ...options, headers });
      if (capture?.id !== created.id) throw new Error('تعذّر مطابقة حالة الصورة بطلب الالتقاط.');
    }
    if (capture.state !== 'ready') throw new Error('تعذّر التقاط صورة من خرج البث.');
    if (capture.expiresAt <= Date.now()) throw new CaptureExpired();

    const response = await fetch(statusPath + '/file', {
      ...options,
      credentials: 'same-origin',
      headers: { ...headers, 'X-NRCS-Client': 'web', Accept: 'image/jpeg' },
    });
    if (!response.ok) {
      const detail = await response.json().catch(() => null);
      throw new ApiError(response.status, detail?.error || 'تعذّر تنزيل صورة البث من الخادم.', detail?.code);
    }
    if (response.headers.get('content-type')?.split(';')[0].toLowerCase() !== 'image/jpeg') {
      throw new Error('لم يُعد الجسر صورة JPEG للّقطة.');
    }
    const jpeg = await response.blob();
    if (capture.expiresAt <= Date.now()) throw new CaptureExpired();
    if (!jpeg.size) throw new Error('صورة البث فارغة.');
    return { capture, jpeg };
  } catch (error) {
    if (error instanceof ApiError && (error.status === 404 || error.status === 410)) throw new CaptureExpired();
    throw error;
  }
}
