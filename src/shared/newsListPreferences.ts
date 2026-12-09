export const NEWS_COLUMNS = ['category', 'priority', 'author', 'updatedAt'] as const;
export type NewsColumn = typeof NEWS_COLUMNS[number];
export type NewsListDensity = 'standard' | 'compact';
export function isNewsListDensity(value: unknown): value is NewsListDensity {
  return value === 'standard' || value === 'compact';
}
export interface NewsListPreferences { pageSize: number; columns: NewsColumn[]; density?: NewsListDensity }
export function sanitizeNewsListPreferences(raw: any): NewsListPreferences {
  return {
    ...(isNewsListDensity(raw?.density) ? { density: raw.density } : {}),
    pageSize: [10, 25, 50, 100].includes(raw?.pageSize) ? raw.pageSize : 50,
    columns: Array.isArray(raw?.columns) ? [...new Set<NewsColumn>(raw.columns.filter((key: any) => NEWS_COLUMNS.includes(key)))] : [...NEWS_COLUMNS],
  };
}

type ViewDensityScope = { userId: string; dbId: string };
type DensityStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function newsViewDensityKey({ userId, dbId }: ViewDensityScope) {
  return `nrcs-news-list-preferences:${encodeURIComponent(userId)}:view-density:${encodeURIComponent(dbId)}`;
}

function viewDensityEntries(value: string | null): [string, NewsListDensity][] {
  try {
    const rows: unknown = JSON.parse(value ?? '{}');
    return rows && typeof rows === 'object' && !Array.isArray(rows)
      ? Object.entries(rows).filter((entry): entry is [string, NewsListDensity] => isNewsListDensity(entry[1]))
      : [];
  } catch { return []; }
}

export function readNewsViewDensity(scope: ViewDensityScope, viewId: string, storage?: Pick<Storage, 'getItem'>) {
  try {
    return viewDensityEntries((storage ?? localStorage).getItem(newsViewDensityKey(scope)))
      .find(([id]) => id === viewId)?.[1];
  } catch { return undefined; }
}

export function rememberNewsViewDensity(scope: ViewDensityScope, viewId: string, density?: NewsListDensity, storage?: DensityStorage) {
  try {
    const device = storage ?? localStorage;
    const key = newsViewDensityKey(scope);
    const rows = viewDensityEntries(device.getItem(key)).filter(([id]) => id !== viewId);
    if (density !== undefined) rows.push([viewId, density]);
    // An older client cannot prune its local entry after deleting a server view. Bound this cache.
    if (rows.length) device.setItem(key, JSON.stringify(Object.fromEntries(rows.slice(-30))));
    else device.removeItem(key);
    return true;
  } catch { return false; }
}
