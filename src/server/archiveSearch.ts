import type { NewsroomDatabase } from './db';
import { didYouMean, parseQuery } from '../shared/arabicSearch';
import { archiveMatch } from './archiveIndex';
import type { NewsArchiveFilters } from '../shared/newsArchive';

/**
 * Archive search with the same Arabic matching as the newsroom screens (hamza/ة/ى variants,
 * diacritics, attached و/ب/ال, plural endings, "exact phrases", -excluded words), best match first,
 * newest first on equal relevance. Symbol-only queries keep the literal SQL search.
 */

export interface ArchiveItem {
  id: string;
  title: string;
  summary: string;
  status: string;
  categoryName: string;
  authorName: string;
  publishDate: string | null;
  updatedAt: string;
}

interface ArchiveRow {
  id: string;
  d: any;
  updatedAt: string;
}

const toItem = (r: ArchiveRow): ArchiveItem => ({
  id: r.id,
  title: r.d.title || '',
  summary: r.d.summary || '',
  status: r.d.status,
  categoryName: r.d.categoryName || '',
  authorName: r.d.authorName || '',
  publishDate: r.d.publishDate || null,
  updatedAt: r.updatedAt,
});

export function searchArchive(
  db: NewsroomDatabase,
  beforeIso: string,
  query: string,
  limit: number,
  offset: number,
  filters: NewsArchiveFilters = {},
): { total: number; items: ArchiveItem[]; suggestion?: string } {
  const q = query.trim();
  if (!q || parseQuery(q).empty) return db.searchNewsArchive(beforeIso, q, limit, offset, filters);
  const ranked = db.rankNewsArchive(beforeIso, q, archiveMatch(q), limit, offset, filters);
  const result: { total: number; items: ArchiveItem[]; suggestion?: string } = {
    total: ranked.total,
    items: ranked.items.map(row => toItem({ ...row, d: db.resolveCurrentNames('news', row.d) })),
  };
  if (ranked.total <= 2 && offset === 0 && !filters.station && !filters.excludedStations && !filters.from && !filters.to) {
    const fixed = didYouMean(q, db.archiveVocabulary(beforeIso));
    if (fixed && db.rankNewsArchive(beforeIso, fixed, archiveMatch(fixed), 0, 0).total > ranked.total) result.suggestion = fixed;
  }
  return result;
}

export async function searchArchiveAsync(
  db: NewsroomDatabase,
  beforeIso: string,
  query: string,
  limit: number,
  offset: number,
  filters: NewsArchiveFilters = {},
): Promise<{ total: number; items: ArchiveItem[]; suggestion?: string }> {
  const q = query.trim();
  if (!q || parseQuery(q).empty) return db.searchNewsArchiveAsync(beforeIso, q, limit, offset, filters);
  const ranked = await db.rankNewsArchiveAsync(beforeIso, q, archiveMatch(q), limit, offset, filters);
  const result: { total: number; items: ArchiveItem[]; suggestion?: string } = {
    total: ranked.total,
    items: ranked.items.map(row => toItem({ ...row, d: db.resolveCurrentNames('news', row.d) })),
  };
  if (ranked.total <= 2 && offset === 0 && !filters.station && !filters.excludedStations && !filters.from && !filters.to) {
    const fixed = didYouMean(q, await db.archiveVocabularyAsync(beforeIso));
    if (fixed && (await db.rankNewsArchiveAsync(beforeIso, fixed, archiveMatch(fixed), 0, 0)).total > ranked.total) result.suggestion = fixed;
  }
  return result;
}
