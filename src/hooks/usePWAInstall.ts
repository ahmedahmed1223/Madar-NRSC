import { useSyncExternalStore } from 'react';
interface InstallEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed' }>;
}

const subscribers = new Set<() => void>();
let state = { prompt: null as InstallEvent | null, installed: false, ios: false };
let listening = false;

function update(next: Partial<typeof state>) {
  state = { ...state, ...next };
  subscribers.forEach(listener => listener());
}

export function listenForPWAInstall() {
  if (listening || typeof window === 'undefined') return;
  listening = true;
  const display = window.matchMedia('(display-mode: standalone)');
  const standalone = () => display.matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
  update({
    installed: standalone(),
    ios: /iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
  });
  display.addEventListener('change', () => update({ installed: standalone() }));
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    update({ prompt: event as InstallEvent });
  });
  window.addEventListener('appinstalled', () => update({ installed: true, prompt: null }));
}

const subscribe = (listener: () => void) => {
  subscribers.add(listener);
  return () => { subscribers.delete(listener); };
};
const snapshot = () => state;

async function install() {
  const event = state.prompt;
  if (!event) return false;
  update({ prompt: null });
  try {
    await event.prompt();
    if ((await event.userChoice).outcome !== 'accepted') return false;
    update({ installed: true });
    return true;
  } catch {
    return false;
  }
}

export function usePWAInstall() {
  const current = useSyncExternalStore(subscribe, snapshot, snapshot);
  return { isInstallable: !!current.prompt, isInstalled: current.installed, isIOS: current.ios, install };
}
