import type { CoverageNewsDate } from './coverageSourceDate';

export const COVERAGE_REVIEW_ARTICLE_LIMIT = 12;

export type CoverageResearchSource = { kind: 'wire'; id: string; title: string; name: string }
  | { kind: 'catalog'; name: string };

export interface CoverageResearchArticle {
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
