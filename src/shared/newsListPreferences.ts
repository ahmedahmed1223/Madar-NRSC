export const NEWS_COLUMNS = ['category', 'priority', 'author', 'updatedAt'] as const;
export type NewsColumn = typeof NEWS_COLUMNS[number];
export type NewsListDensity = 'standard' | 'compact';
export interface NewsListPreferences {
  pageSize: number;
  columns: NewsColumn[];
  density: NewsListDensity;
}

export function isNewsListDensity(value: unknown): value is NewsListDensity {
  return value === 'standard' || value === 'compact';
}
export function sanitizeNewsListPreferences(raw: any): NewsListPreferences {
  return {
    pageSize: [10, 25, 50, 100].includes(raw?.pageSize) ? raw.pageSize : 50,
    density: isNewsListDensity(raw?.density) ? raw.density : 'standard',
    columns: Array.isArray(raw?.columns) ? [...new Set<NewsColumn>(raw.columns.filter((key: any) => NEWS_COLUMNS.includes(key)))] : [...NEWS_COLUMNS],
  };
}
