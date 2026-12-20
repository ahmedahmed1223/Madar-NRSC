/** Shared terminals keep the current editor's work in this tab, never in another account's queue. */
const KEY = 'madar:offline-workspace:online-only';
let enabled: boolean | undefined;
let activeScope = '';
type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const drafts = new Map<string, Map<string, string>>();
const metadata = new Map<string, Map<string, string>>();

export function sharedTerminalEnabled() {
  // Pin the choice for this page. A preference change in another tab must not
  // redirect a save or discard the drafts that are currently being edited.
  if (typeof window === 'undefined' && enabled === undefined) return false;
  if (enabled === undefined) {
    try { enabled = localStorage.getItem(KEY) === 'true'; }
    catch { enabled = false; }
  }
  return enabled;
}

export function setSharedTerminal(enabledNext: boolean) {
  try {
    if (enabledNext) localStorage.setItem(KEY, 'true');
    else localStorage.removeItem(KEY);
    if ((localStorage.getItem(KEY) === 'true') !== enabledNext) return false;
    enabled = enabledNext;
    return true;
  } catch { return false; }
}

export function selectTerminalAccount(userId: string, databaseId: string | null) {
  activeScope = JSON.stringify([userId, databaseId]);
}

function temporaryStorage(collection: Map<string, Map<string, string>>): DraftStorage {
  const scope = activeScope;
  let entries = collection.get(scope);
  if (!entries) {
    entries = new Map();
    collection.set(scope, entries);
  }
  const storage = entries;
  return {
    getItem: key => storage.get(key) ?? null,
    setItem: (key, value) => { storage.set(key, value); },
    removeItem: key => { storage.delete(key); },
  };
}

export const workspaceDraftStorage = (): DraftStorage =>
  sharedTerminalEnabled() ? temporaryStorage(drafts) : localStorage;

export const workspaceSessionStorage = (): DraftStorage =>
  sharedTerminalEnabled() ? temporaryStorage(metadata) : sessionStorage;

export const hasTerminalDrafts = () => sharedTerminalEnabled() && Boolean(drafts.get(activeScope)?.size);

/** Only after the server confirms logout and the authenticated editor has unmounted. */
export function clearTerminalSession() {
  drafts.delete(activeScope);
  metadata.delete(activeScope);
  activeScope = '';
}
