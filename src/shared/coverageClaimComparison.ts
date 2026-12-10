import type { CoverageNewsDate } from './coverageSourceDate';

export const COVERAGE_CITATION_LIMIT = 2;
export const COVERAGE_QUOTE_LIMIT = 420;

export type ClaimEvidenceRelation = 'supports' | 'contradicts' | 'unclear';
export type ClaimComparisonStatus = 'supported' | 'conflicting' | 'needs-verification' | 'insufficient';

type ClaimScope = { dbId: string; userId: string };
type ClaimRecord = { articleId: string; title: string; eventDate?: CoverageNewsDate };
type SourceRecord = {
  articleId: string;
  wireId: string;
  title: string;
  source: string;
  date?: CoverageNewsDate;
  dateKind: 'published' | 'observed';
  retrievedAt?: CoverageNewsDate;
};

export interface ClaimSourceOption extends SourceRecord {
  version: number;
  excerpts: string[];
}

export interface ClaimComparisonPrepared {
  storyId: string;
  scope: ClaimScope;
  canJudge: boolean;
  claim: ClaimRecord & { version: number; excerpts: string[] };
  sources: ClaimSourceOption[];
}

export interface ClaimComparisonCitation extends SourceRecord {
  quote: string;
  relation: ClaimEvidenceRelation;
  reason?: string;
}

export interface ClaimComparison {
  storyId: string;
  scope: ClaimScope;
  status: ClaimComparisonStatus;
  claim: ClaimRecord & { quote: string };
  evidence: ClaimComparisonCitation[];
}
