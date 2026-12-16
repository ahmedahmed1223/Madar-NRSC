import { apiService } from './api';
import './pushTrials';

/** Web Push works on HTTPS (or localhost) in browsers with service workers. */
export function pushSupport(): { ok: boolean; reason?: string } {
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !('PushManager' in window) || !('Notification' in window)) {
    return { ok: false, reason: 'متصفحك لا يدعم تنبيهات الجهاز. على آيفون: أضف مدار إلى الشاشة الرئيسية ثم افتحه من هناك.' };
  }
  if (!window.isSecureContext) return { ok: false, reason: 'تنبيهات الجهاز تتطلب فتح مدار عبر HTTPS.' };
  return { ok: true };
}

let registration: Promise<ServiceWorkerRegistration> | null = null;
export function registerServiceWorker(): Promise<ServiceWorkerRegistration> | null {
  if (typeof window === 'undefined' || !window.isSecureContext || !('serviceWorker' in navigator)) return null;
  registration ??= navigator.serviceWorker.register('/sw.js', { scope: '/' }).catch(error => {
    // A temporary offline/server failure must not poison every later enable attempt.
    registration = null;
    throw error;
  });
  return registration;
}

function urlBase64ToUint8Array(base64: string): Uint8Array<ArrayBuffer> {
  const padded = (base64 + '='.repeat((4 - (base64.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/');
  const raw = atob(padded);
  const out = new Uint8Array(new ArrayBuffer(raw.length));
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i);
  return out;
}

export async function currentPushSubscription(): Promise<PushSubscription | null> {
  if (!pushSupport().ok) return null;
  const reg = await registerServiceWorker();
  const active = reg && (reg.active ? reg : await navigator.serviceWorker.ready);
  return active ? active.pushManager.getSubscription() : null;
}

/** Asks permission, subscribes this browser and registers it on the server. */
export async function enablePush(publicKey: string, renew = false): Promise<void> {
  const support = pushSupport();
  if (!support.ok) throw new Error(support.reason);
  const permission = await Notification.requestPermission();
  if (permission !== 'granted') throw new Error('رُفض إذن التنبيهات؛ فعّله من إعدادات الموقع في المتصفح ثم أعد المحاولة');
  const registered = await registerServiceWorker()!;
  const reg = registered.active ? registered : await navigator.serviceWorker.ready;
  let sub = await reg.pushManager.getSubscription();
  const key = urlBase64ToUint8Array(publicKey);
  if (sub) {
    // A subscription made with other server keys must be replaced.
    const current = sub.options.applicationServerKey ? new Uint8Array(sub.options.applicationServerKey) : null;
    if (renew || !current || current.length !== key.length || current.some((b, i) => b !== key[i])) {
      const oldEndpoint = sub.endpoint;
      if (!await sub.unsubscribe()) throw new Error('تعذّر تجديد اشتراك هذا الجهاز. أعد فتح المتصفح ثم حاول مجدداً.');
      await apiService.removePushSubscription(oldEndpoint);
      sub = null;
    }
  }
  sub ??= await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: key });
  await apiService.savePushSubscription(sub.toJSON());
}

export async function disablePush(): Promise<void> {
  const sub = await currentPushSubscription();
  if (!sub) return;
  await apiService.removePushSubscription(sub.endpoint);
  await sub.unsubscribe();
}
