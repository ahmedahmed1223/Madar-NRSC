import type { NewsItem } from '../types';
import { activeReviewClaim, awaitsMyReview, fieldIntake, isQualityPassed } from './newsWorkflow';

export type ReviewStage = 'ALL' | 'QUALITY' | 'DECISION' | 'MINE';

/** Keep the original desk order, but re-check eligibility against the latest visible rows. */
export function reviewRoute(
  ids: readonly string[], current: string, stage: ReviewStage,
  userId: string, can: (permission: string) => boolean, rows: readonly NewsItem[],
  pending: (id: string) => boolean, now = Date.now(),
) {
  const visible = new Map(rows.map(item => [item.id, item]));
  const queue = ids.filter(id => {
    if (id === current) return true;
    const item = visible.get(id);
    if (!item || pending(id) || !awaitsMyReview(can, userId, item, now)) return false;
    if (stage === 'MINE') return activeReviewClaim(item, now)?.userId === userId;
    if (stage === 'QUALITY') return !isQualityPassed(item);
    if (stage === 'DECISION') return isQualityPassed(item);
    return true;
  });
  const index = queue.indexOf(current);
  return index < 0 || queue.length < 2 ? {} : {
    position: `${index + 1} من ${queue.length}`,
    next: queue[(index + 1) % queue.length],
  };
}

export function approvalCandidates(ids: string[], rows: readonly NewsItem[]) {
  const eligible = new Set(rows.filter(row => !row.deletedAt && !row.aiAssisted && row.status === 'UNDER_REVIEW' && !fieldIntake(row)).map(row => row.id));
  return ids.filter(id => eligible.has(id));
}

/** Cancelling a schedule is a distinct decision even though its target happens to be APPROVED. */
export function sameReviewTarget(original: NewsItem, latest?: NewsItem) {
  return !!latest && !latest.deletedAt && original.id === latest.id && original.status === latest.status &&
    original.scheduledDate === latest.scheduledDate && original.updatedAt === latest.updatedAt;
}
