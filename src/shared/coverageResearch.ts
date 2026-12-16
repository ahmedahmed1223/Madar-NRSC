import { foldArabic } from './arabicSearch';
import { stationWall } from './stationTime';
import type { CoverageNewsDate } from './coverageSourceDate';

export const COVERAGE_REVIEW_ARTICLE_LIMIT = 12;

export type CoverageResearchSource = { kind: 'wire'; id: string; title: string; name: string }
  | { kind: 'catalog'; name: string };

export interface CoverageResearchArticle {
  responsible?: string;
  id: string;
  title: string;
  eventDate?: CoverageNewsDate;
  source?: CoverageResearchSource;
}

export type CoverageResearchGapKind = 'missing-brief' | 'missing-location' | 'no-articles'
  | 'missing-event-date' | 'missing-source-record' | 'different-dates';

export interface CoverageResearchGap {
  kind: CoverageResearchGapKind;
  articleIds: string[];
}

export interface CoverageResearch {
  storyId: string;
  scope: { dbId: string; userId: string };
  timeZone: string;
  context: { title: string; description?: string; location?: string };
  articles: CoverageResearchArticle[];
  gaps: CoverageResearchGap[];
  angles: ('context' | 'field' | 'human')[];
}

export function differentDates(articles: CoverageResearchArticle[], timeZone: string): string[] {
  const byHeadline = new Map<string, { id: string; day: string }[]>();
  for (const article of articles) {
    const headline = foldArabic(article.title);
    if (!headline || !article.eventDate) continue;
    const { value, precision } = article.eventDate;
    const day = precision === 'day' ? value : stationWall(Date.parse(value), timeZone).date;
    const group = byHeadline.get(headline) || [];
    group.push({ id: article.id, day });
    byHeadline.set(headline, group);
  }
  return [...byHeadline.values()].flatMap(group =>
    new Set(group.map(item => item.day)).size > 1 ? group.map(item => item.id) : []);
}

export function combineCoverageReviews(pages: CoverageResearch[]): CoverageResearch {
  const first = pages[0];
  if (!first || pages.some(page => page.storyId !== first.storyId || page.scope.userId !== first.scope.userId ||
    page.scope.dbId !== first.scope.dbId || page.timeZone !== first.timeZone ||
    JSON.stringify(page.context) !== JSON.stringify(first.context))) throw new Error('Coverage scope changed');
  const articles = [...new Map(pages.flatMap(page => page.articles.map(article => [article.id, article] as const))).values()];
  const gaps = new Map<CoverageResearchGapKind, Set<string>>();
  for (const gap of pages.flatMap(page => page.gaps)) {
    if (gap.kind === 'different-dates' || (gap.kind === 'no-articles' && articles.length)) continue;
    const ids = gaps.get(gap.kind) ?? new Set<string>();
    for (const id of gap.articleIds) ids.add(id);
    gaps.set(gap.kind, ids);
  }
  const discordant = differentDates(articles, first.timeZone);
  if (discordant.length) gaps.set('different-dates', new Set(discordant));
  return { ...first, articles, angles: [...new Set(pages.flatMap(page => page.angles))],
    gaps: Array.from(gaps, ([kind, ids]) => ({ kind, articleIds: [...ids] })) };
}
