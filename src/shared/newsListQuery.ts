import type { Category, NewsItem, NewsStatus } from '../types';
import { toLocalInputValue } from './dates';
import { resolveCategoryId } from './newsCategories';
import { matchesRecordQuery } from './search';

export type NewsListTab = 'ALL' | NewsStatus | 'BREAKING';

export interface NewsListQuery {
  items: NewsItem[];
  tab: NewsListTab;
  categories: Category[];
  categoryIds: Set<string> | null;
  selectedSource: string;
  selectedPriority: string;
  onlyMine: boolean;
  currentUserId: string;
  authorId: string;
  fromDate: string;
  toDate: string;
  searchQuery: string;
  isBreakingLive: (item: NewsItem) => boolean;
}

/** Apply the newsroom's list filters in one place so the view only owns UI state. */
export function filterNewsList({
  items, tab, categories, categoryIds, selectedSource, selectedPriority,
  onlyMine, currentUserId, authorId, fromDate, toDate, searchQuery, isBreakingLive,
}: NewsListQuery): NewsItem[] {
  const hasSearch = !!searchQuery.trim();
  const hasDateFilter = !!(fromDate || toDate);
  const aliases = new Map<string, string[]>();
  // Alias text and wall-clock conversion are only used by their active filters.
  // Keep date conversion live when a date bound is supplied (the station zone can change).
  for (const row of hasSearch ? categories : []) {
    const id = row.mergedIntoId || row.id;
    if (!aliases.has(id)) aliases.set(id, []);
    aliases.get(id)!.push(row.nameAr);
  }
  return items.filter((item) => {
    if (tab === 'BREAKING') {
      if (!isBreakingLive(item)) return false;
    } else if (tab !== 'ALL' && item.status !== tab) return false;
    if (categoryIds && !categoryIds.has(item.categoryId || resolveCategoryId(categories, item.categoryName || ''))) return false;
    if (selectedSource !== 'ALL' && item.sourceId !== selectedSource) return false;
    if (selectedPriority !== 'ALL' && item.priority !== selectedPriority) return false;
    if (onlyMine && item.authorId !== currentUserId) return false;
    if (authorId !== 'ALL' && item.authorId !== authorId) return false;
    if (hasDateFilter) {
      const day = item.updatedAt ? toLocalInputValue(item.updatedAt).slice(0, 10) : '';
      if (fromDate && (!day || day < fromDate)) return false;
      if (toDate && (!day || day > toDate)) return false;
    }
    if (hasSearch && !matchesRecordQuery(searchQuery, item.id, item.title, item.shortTitle, item.summary, item.authorName, item.categoryName, item.sourceName, item.locationName, item.keywords || [],
      aliases.get(resolveCategoryId(categories, item.categoryId || item.categoryName || '')) || [])) return false;
    return true;
  });
}
