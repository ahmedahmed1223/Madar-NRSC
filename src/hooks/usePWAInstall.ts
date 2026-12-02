import { useEffect, useState } from 'react';

interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

let capturedPrompt: BeforeInstallPromptEvent | null = null;
const promptListeners = new Set<(prompt: BeforeInstallPromptEvent | null) => void>();

function notifyPrompt(next: BeforeInstallPromptEvent | null) {
  capturedPrompt = next;
  for (const listener of promptListeners) listener(next);
}

if (typeof window !== 'undefined') {
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    notifyPrompt(e as BeforeInstallPromptEvent);
  });
  window.addEventListener('appinstalled', () => {
    notifyPrompt(null);
  });
}

function detectStandalone(): boolean {
  if (typeof window === 'undefined') return false;
  return (
    window.matchMedia('(display-mode: standalone)').matches ||
    window.matchMedia('(display-mode: window-controls-overlay)').matches ||
    (window.navigator as unknown as { standalone?: boolean }).standalone === true
  );
}

function detectIOS(): boolean {
  if (typeof window === 'undefined') return false;
  const ua = window.navigator.userAgent.toLowerCase();
  const isIPadOS = /macintosh/.test(ua) && (window.navigator.maxTouchPoints ?? 0) > 1;
  return /iphone|ipad|ipod/.test(ua) || isIPadOS;
}

/** Sync unread count to the OS app icon badge when running as an installed PWA. */
export function syncAppBadge(count: number): void {
  if (typeof navigator === 'undefined') return;
  const nav = navigator as Navigator & {
    setAppBadge?: (contents?: number) => Promise<void>;
    clearAppBadge?: () => Promise<void>;
  };
  if (count > 0 && typeof nav.setAppBadge === 'function') {
    void nav.setAppBadge(count).catch(() => undefined);
  } else if (typeof nav.clearAppBadge === 'function') {
    void nav.clearAppBadge().catch(() => undefined);
  }
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] = useState<BeforeInstallPromptEvent | null>(() => capturedPrompt);
  const [isInstalled, setIsInstalled] = useState<boolean>(detectStandalone);
  const [isIOS] = useState<boolean>(detectIOS);
  const [isOfflineReady, setIsOfflineReady] = useState<boolean>(
    () => typeof navigator !== 'undefined' && Boolean(navigator.serviceWorker?.controller),
  );

  useEffect(() => {
    if (typeof window === 'undefined') return;
    setDeferredPrompt(capturedPrompt);
    setIsInstalled(detectStandalone());

    const onPrompt = (next: BeforeInstallPromptEvent | null) => setDeferredPrompt(next);
    promptListeners.add(onPrompt);

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };
    const standaloneMedia = window.matchMedia('(display-mode: standalone)');
    const onDisplayChange = () => setIsInstalled(detectStandalone());
    const onControllerChange = () => setIsOfflineReady(Boolean(navigator.serviceWorker?.controller));

    window.addEventListener('appinstalled', handleAppInstalled);
    standaloneMedia.addEventListener?.('change', onDisplayChange);
    navigator.serviceWorker?.addEventListener('controllerchange', onControllerChange);

    return () => {
      promptListeners.delete(onPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      standaloneMedia.removeEventListener?.('change', onDisplayChange);
      navigator.serviceWorker?.removeEventListener('controllerchange', onControllerChange);
    };
  }, []);

  const install = async () => {
    const promptEvent = deferredPrompt || capturedPrompt;
    if (!promptEvent) return false;
    try {
      await promptEvent.prompt();
      const { outcome } = await promptEvent.userChoice;
      if (outcome === 'accepted') {
        setIsInstalled(true);
        return true;
      }
    } catch (e) {
      console.error('PWA installation error:', e);
    } finally {
      if (capturedPrompt === promptEvent) notifyPrompt(null);
    }
    return false;
  };

  return {
    isInstallable: !!deferredPrompt,
    isInstalled,
    isIOS,
    isOfflineReady,
    install,
  };
}
