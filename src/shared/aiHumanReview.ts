import type { Episode } from '../types';

export interface AiReviewReceipt {
  byId: string;
  byName: string;
  at: string;
  /** Current saved text shown to the reviewer immediately before signing. */
  version: number;
}

export interface AiReviewFields {
  aiAssisted?: boolean;
  aiReview?: AiReviewReceipt;
  /** One-shot acknowledgement, consumed by the server and never persisted. */
  aiReviewVersion?: number;
}

export const AI_REVIEW_REQUIRED = 'افتح المادة المحفوظة وأقرّ بمراجعة النص ومصادره قبل الاعتماد أو النشر.';
export const AI_REVIEW_LABEL = 'راجعتُ النص وكل معلومة موثّقة من مصدرها داخل المادة';

export function episodeAiText(episode?: Partial<Episode>) {
  const intro = episode?.introAiAssisted && episode.introScript ? episode.introScript : '';
  const questions = (Array.isArray(episode?.questions) ? episode.questions : [])
    .filter(q => q?.aiAssisted)
    .map(q => ({ id: q.id, text: q.questionText, guest: q.assignedToName, guestId: q.guestId, topic: q.topicName,
      segmentId: q.segmentId, notes: q.notes, parentId: q.parentId, kind: q.kind }));
  return { intro, questions };
}

export function episodeAiReviewPending(episode?: Partial<Episode>) {
  return !!episode && !episode.aiReview && (!!(episode.introAiAssisted && episode.introScript) ||
    (Array.isArray(episode.questions) && episode.questions.some(q => q?.aiAssisted)));
}
