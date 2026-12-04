import { useEffect, useState } from 'react';
import { activeNotificationSnoozes, notificationSnoozeKey, readNotificationSnoozes, SNOOZE_MS, type NotificationSnoozes } from '../shared/notificationInbox';

const SNOOZE_CHANGED = 'madar:notification-snoozes';
const EMPTY: NotificationSnoozes = {};
const load = (userId: string) => ({
  userId,
  entries: readNotificationSnoozes({ getItem: (key) => window.localStorage.getItem(key) }, userId, Date.now()),
  stored: true,
});

export function useNotificationSnoozes(userId: string) {
  const [state, setState] = useState(() => load(userId));
  const [now, setNow] = useState(Date.now);
  const entries = state.userId === userId ? state.entries : EMPTY;

  useEffect(() => {
    setState(load(userId));
    setNow(Date.now());
  }, [userId]);

  useEffect(() => {
    const onLocalChange = (event: Event) => {
      const changed = (event as CustomEvent<typeof state>).detail;
      if (changed.userId !== userId) return;
      setState(changed);
      setNow(Date.now());
    };
    const onStorage = (event: StorageEvent) => {
      if (event.key !== notificationSnoozeKey(userId) && event.key !== null) return;
      setState(load(userId));
      setNow(Date.now());
    };
    window.addEventListener(SNOOZE_CHANGED, onLocalChange);
    window.addEventListener('storage', onStorage);
    return () => {
      window.removeEventListener(SNOOZE_CHANGED, onLocalChange);
      window.removeEventListener('storage', onStorage);
    };
  }, [userId]);

  useEffect(() => {
    const next = Object.values(entries).reduce((earliest, expiry) => expiry > now ? Math.min(earliest, expiry) : earliest, Infinity);
    if (!Number.isFinite(next)) return;
    const timer = window.setTimeout(() => setNow(Date.now()), Math.max(0, next - Date.now()));
    return () => window.clearTimeout(timer);
  }, [entries, now]);

  const update = (ids: readonly string[], snoozed: boolean) => {
    const time = Date.now();
    const next = activeNotificationSnoozes(entries, time);
    for (const id of ids) {
      if (snoozed) next[id] = time + SNOOZE_MS;
      else delete next[id];
    }
    let stored = true;
    try {
      window.localStorage.setItem(notificationSnoozeKey(userId), JSON.stringify(next));
    } catch {
      stored = false;
    }
    const changed = { userId, entries: next, stored };
    setState(changed);
    window.dispatchEvent(new CustomEvent(SNOOZE_CHANGED, { detail: changed }));
    setNow(time);
  };

  return { entries, now, update, storageFailed: state.userId === userId && !state.stored };
}
