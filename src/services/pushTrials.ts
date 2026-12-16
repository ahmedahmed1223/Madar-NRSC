import { newId } from '../shared/ids';

type Trial = {
  id: string;
  sentAt: number;
  accepted?: boolean;
  openedAt?: number;
  feedback?: string;
};

const key = (user: string) => 'madar-push-trials:' + user;
const changed = 'madar-push-trial-changed';
const validId = /^trial-[a-z0-9-]{5,50}$/;

export function readTrials(user: string): Trial[] {
  try {
    const rows = JSON.parse(localStorage.getItem(key(user)) || '[]');
    return rows.filter((row: Trial) => validId.test(row?.id) && Number.isFinite(row.sentAt)).slice(0, 10);
  } catch { return []; }
}

export function updateTrial(user: string, id: string, patch: Partial<Trial>) {
  try {
    const rows = readTrials(user);
    const row = rows.find(item => item.id === id);
    if (!row && !patch.sentAt) return;
    if (!row) rows.unshift({ id, sentAt: patch.sentAt! });
    Object.assign(row || rows[0], patch);
    localStorage.setItem(key(user), JSON.stringify(rows.slice(0, 10)));
    window.dispatchEvent(new Event(changed));
  } catch { /* Local diagnostics must never interrupt delivery. */ }
}

export function startTrial(user: string) {
  const id = newId('trial');
  updateTrial(user, id, { sentAt: Date.now() });
  return id;
}

export function watchTrials(refresh: () => void) {
  window.addEventListener(changed, refresh);
  window.addEventListener('storage', refresh);
  return () => {
    window.removeEventListener(changed, refresh);
    window.removeEventListener('storage', refresh);
  };
}

function opened(address: string) {
  try {
    const url = new URL(address);
    const id = url.searchParams.get('deviceTest');
    if (url.origin !== location.origin || url.searchParams.get('open') !== '/alerts' || !id || !validId.test(id)) return;
    for (const storageKey of Object.keys(localStorage)) {
      if (!storageKey.startsWith(key(''))) continue;
      const user = storageKey.slice(key('').length);
      const row = readTrials(user).find(item => item.id === id);
      if (row && !row.openedAt) updateTrial(user, id, { openedAt: Date.now() });
    }
  } catch { /* Invalid or unavailable local state. */ }
}

if (typeof window !== 'undefined' && window.location?.href) {
  opened(window.location.href);
  navigator.serviceWorker?.addEventListener?.('message', event => {
    if (event.data?.type === 'open-link') opened(event.data.url);
  });
}
