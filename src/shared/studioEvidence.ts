export type StudioEvidenceKind = 'news' | 'wire' | 'story' | 'episode' | 'program';
export type StudioEvidenceWorkspace = 'newsroom' | 'programmes';

export interface StudioEvidenceHit {
  id: string;
  kind: StudioEvidenceKind;
  title: string;
  excerpt: string;
  source?: string;
  eventDate?: string;
  publishedAt?: string;
  retrievedAt?: string;
  href: string;
  relatedArticleId?: string;
  version: number;
  canAttach?: boolean;
  attachReason?: string;
  publishedExcerpt?: { title: string; text: string };
}

export type StudioEvidenceOrder = 'lexical' | 'semantic' | 'hybrid';

export interface StudioEvidenceSearch {
  digest?: { minimum: number; quotes: ReturnType<typeof import('./editorialAssistance').citedExtracts> };
  ranking?: { requested: StudioEvidenceOrder; applied: StudioEvidenceOrder };
  workspace: StudioEvidenceWorkspace;
  contextId?: string;
  scope: { userId: string; dbId: string };
  query: string;
  items: StudioEvidenceHit[];
  total: number;
  partial: boolean;
}
