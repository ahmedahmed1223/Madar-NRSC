import { pushRecent, sanitizeRecent, type RecentEntry } from '../shared/commandPalette';

type RecentStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
export type RecentScope = { userId: string; databaseId: string | null };
export const recentScopeKey = ({ userId, databaseId }: RecentScope) =>
  userId && databaseId ? `nrcs-recent-records:${JSON.stringify([databaseId, userId])}` : null;

/** Retired history included titles without database identity, so it cannot be safely migrated. */
export function loadRecent(scope: RecentScope, storage?: RecentStorage): RecentEntry[] {
  const key = recentScopeKey(scope);
  if (!key) return [];
  try {
    const store = storage ?? localStorage;
    const legacy = `nrcs-recent-items:${scope.userId}`;
    if (store.getItem(legacy) !== null) store.removeItem(legacy);
    return sanitizeRecent(JSON.parse(store.getItem(key) || 'null'));
  } catch { return []; }
}

export function rememberRecent(scope: RecentScope, entry: RecentEntry, storage?: RecentStorage): RecentEntry[] {
  const key = recentScopeKey(scope);
  if (!key) return [];
  const next = pushRecent(loadRecent(scope, storage), entry);
  try { (storage ?? localStorage).setItem(key, JSON.stringify(next)); }
  catch { /* Browser storage is optional. */ }
  return next;
}

export function clearRecent(scope: RecentScope, storage?: RecentStorage): void {
  const key = recentScopeKey(scope);
  if (!key) return;
  try { (storage ?? localStorage).removeItem(key); }
  catch { /* Browser storage is optional. */ }
}
