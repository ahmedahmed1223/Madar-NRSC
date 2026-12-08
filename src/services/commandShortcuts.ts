import { sanitizeScreenShortcuts } from '../shared/commandPalette';

type ShortcutStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type ShortcutScope = { userId: string; databaseId: string | null };

export const commandShortcutScopeKey = ({ userId, databaseId }: ShortcutScope) =>
  userId && databaseId ? `nrcs-command-shortcuts-v2:${JSON.stringify([databaseId, userId])}` : null;

export function loadCommandShortcuts(scope: ShortcutScope, storage?: ShortcutStore): string[] {
  const key = commandShortcutScopeKey(scope);
  if (!key) return [];
  try {
    const store = storage ?? localStorage;
    const saved = store.getItem(key);
    if (saved !== null) return sanitizeScreenShortcuts(JSON.parse(saved));
    // V1 values were only account-bound screen IDs, never record references. Adopt
    // them once into the first verified database for that account on this device.
    const legacyKey = `nrcs-command-shortcuts:${scope.userId}`;
    const legacy = store.getItem(legacyKey);
    if (legacy === null) return [];
    const ids = sanitizeScreenShortcuts(JSON.parse(legacy));
    store.setItem(key, JSON.stringify(ids));
    store.removeItem(legacyKey);
    return ids;
  } catch { return []; }
}

export function saveCommandShortcuts(scope: ShortcutScope, screenIds: string[], storage?: ShortcutStore): boolean {
  const key = commandShortcutScopeKey(scope);
  if (!key) return false;
  try { (storage ?? localStorage).setItem(key, JSON.stringify(sanitizeScreenShortcuts(screenIds))); return true; }
  catch { return false; }
}
