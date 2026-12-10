export const COVERAGE_RELATION_KIND = 'possible-similarity';
export const COVERAGE_RELATION_LABEL = 'تشابه محتمل';

export interface CoverageRelation {
  kind: typeof COVERAGE_RELATION_KIND;
  storyId: string;
  title: string;
  keywords: string[];
}

export interface CoverageRelationSuggestion extends CoverageRelation {
  version: number;
}

export interface CoverageRelationScope {
  userId: string;
  dbId: string;
}

export interface CoverageRelations {
  storyId: string;
  sourceVersion: number;
  scope: CoverageRelationScope;
  canConfirm: boolean;
  saved: CoverageRelation[];
  suggestions: CoverageRelationSuggestion[];
}
