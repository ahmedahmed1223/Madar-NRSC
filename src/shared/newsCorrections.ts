export interface NewsCorrection {
  reviews?: (CorrectionDestination & DestinationReview)[];
  id: string; newsId: string; newsVersion: number; reason: string; summary: string;
  actorId: string; actorName: string; createdAt: string; relatedCorrectionId?: string;
}
export interface CreateCorrectionInput {
  reviews?: DestinationReview[];
  newsId: string; expectedVersion: number; reason: string; summary: string;
  requestId: string; relatedCorrectionId?: string;
}
export const BULLETIN_SOURCE_CORRECTION = 'BULLETIN_SOURCE_CORRECTION';
export interface CorrectionDestination {
  key: string; label: string; owner: string; version: string;
}
export type CorrectionDecision = 'review' | 'preserve' | 'unaffected';
export type DestinationReview = Pick<CorrectionDestination, 'key' | 'version'> & { decision: CorrectionDecision };
