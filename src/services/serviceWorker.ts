/**
 * Registers the service worker that keeps the app on this device (page shell and built files),
 * so screens still open when a reporter loses the connection. Production builds only: the
 * development server serves source modules that must never be cached.
 */
export function registerAppServiceWorker(): void {
  if (!import.meta.env.PROD) return;
  if (typeof window === 'undefined' || !('serviceWorker' in navigator) || !window.isSecureContext) return;
  const register = async () => {
    try {
      await navigator.serviceWorker.register('/sw.js', { scope: '/' });
      const registration = await navigator.serviceWorker.ready;
      // Retry preparing the app if the first download was interrupted on a mobile connection.
      const prepare = () => {
        if (navigator.onLine !== false) registration.active?.postMessage({ type: 'precache-app' });
      };
      window.addEventListener('online', prepare);
      window.addEventListener('pageshow', event => { if (event.persisted) prepare(); });
      prepare();
    } catch {
      // Without a service worker the app still works online.
    }
  };
  // After the page has loaded, so the first screen is not slowed down.
  if (document.readyState === 'complete') void register();
  else window.addEventListener('load', () => void register(), { once: true });
}
