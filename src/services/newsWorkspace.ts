type WorkspaceStorage = Pick<Storage, 'getItem' | 'setItem'>;
export type NewsDraftRef = { id: string; breaking: boolean; slot: number };
export const MAX_NEWS_WORKSPACE_DRAFTS = 8;
export const isNewsDraftRefId = (id: unknown): id is string =>
  typeof id === 'string' && /^draft-[a-z0-9]{3,16}-[a-z0-9]{8,12}$/.test(id);

const keyFor = (database: string, account: string) => `madar-news-workspace:${JSON.stringify([database, account])}`;

function sanitize(raw: unknown): NewsDraftRef[] {
  if (!Array.isArray(raw)) return [];
  const out: NewsDraftRef[] = [];
  for (const ref of raw.slice(0, MAX_NEWS_WORKSPACE_DRAFTS)) {
    if (ref && isNewsDraftRefId(ref.id) && typeof ref.breaking === 'boolean'
      && Number.isInteger(ref.slot) && ref.slot > 0 && ref.slot <= MAX_NEWS_WORKSPACE_DRAFTS
      && !out.some(r => r.id === ref.id || r.slot === ref.slot)) {
      out.push({ id: ref.id, breaking: ref.breaking, slot: ref.slot });
    }
  }
  return out;
}

export function readNewsWorkspace(storage: WorkspaceStorage, database: string | null, account: string): NewsDraftRef[] {
  if (!database || !account) return [];
  try { return sanitize(JSON.parse(storage.getItem(keyFor(database, account)) ?? '[]')); } catch { return []; }
}

export function writeNewsWorkspace(storage: WorkspaceStorage, database: string | null, account: string, refs: NewsDraftRef[]): boolean {
  if (!database || !account) return false;
  try {
    storage.setItem(keyFor(database, account), JSON.stringify(sanitize(refs)));
    return true;
  } catch { return false; }
}
