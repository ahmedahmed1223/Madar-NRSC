export const COVERAGE_FOLLOW_UP_DAYS = [1, 3, 7] as const;

export type CoverageFollowUpChange = { action: 'subscribe'; days: (typeof COVERAGE_FOLLOW_UP_DAYS)[number] } | { action: 'cancel' };

export interface CoverageFollowUp {
  storyId: string;
  scope: { userId: string; dbId: string; stationId?: string };
  revision: number;
  station?: string;
  status: 'unavailable' | 'idle' | 'active' | 'expired' | 'matched';
  startedAt?: string;
  expiresAt?: string;
  evidence?: { articleId: string; articleTitle: string; wireId: string; title: string; source: string; matchedAt: string };
}
