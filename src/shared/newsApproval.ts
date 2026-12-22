import type { NewsItem, StationEditorialDefaults } from '../types';
import { sameMediaTimeline } from './newsMediaTimeline';
import { isQualityPassed } from './newsWorkflow';

export type RevisionFollowup = {
  userId: string; userName: string; requestedById: string; requestedByName?: string; note: string; at: string;
  receivedAt?: string; completedAt?: string; completedById?: string;
};

export type NewsDecisionOptions = {
  aiReviewVersion?: number;
  scheduledDate?: string;
  revisionUserId?: string;
  urgentApprovalReason?: string;
};

export const newsApprovalLabels = {
  direct: 'اعتماد مباشر',
  quality: 'تدقيق إلزامي قبل الاعتماد',
  independent: 'تدقيق ثم اعتماد من موظف آخر',
};

// In addition to the existing text signature, changes to sources and media
// invalidate a pass even when the displayed headline and body are identical.
const reviewedFields = ['title', 'shortTitle', 'summary', 'content', 'sourceId', 'sourceName', 'wireId',
  'mediaIds', 'mainImageUrl', 'videos', 'videoUrl', 'locationName', 'eventDate', 'stationId', 'approvedOgrafUsage', 'ografInstances'] as const;
export const reviewedContentChanged = (before: Partial<NewsItem>, after: Partial<NewsItem>) =>
  !sameMediaTimeline(before.mediaTimeline, after.mediaTimeline) ||
  reviewedFields.some(key => JSON.stringify(before[key] ?? null) !== JSON.stringify(after[key] ?? null));

export function newsApprovalBlock(item: Partial<NewsItem>, actorId: string, defaults: StationEditorialDefaults) {
  if (item.status !== 'UNDER_REVIEW' || !defaults.newsApprovalPolicy || defaults.newsApprovalPolicy === 'direct') return null;
  if (!isQualityPassed(item)) return 'تتطلب المحطة تدقيق النسخة الحالية قبل الاعتماد.';
  if (defaults.newsApprovalPolicy === 'independent' && item.qualityCheck?.byId === actorId) {
    return 'يتولى الاعتماد النهائي موظف آخر غير المدقّق.';
  }
  return null;
}

export const urgentApprovalAllowed = (item: Partial<NewsItem>, defaults: StationEditorialDefaults) =>
  defaults.urgentApprovalException === true && (item.priority === 'URGENT' || item.priority === 'CRITICAL');

export function correctionChoices(item: Partial<NewsItem>) {
  const choices = [
    { id: item.authorId, label: 'الكاتب أو المراسل', name: item.authorName },
    { id: item.deskAssignment?.userId, label: 'المحرر المكلّف', name: item.deskAssignment?.userName },
    { id: item.qualityCheck?.byId, label: 'مراقب الجودة', name: item.qualityCheck?.byName },
  ];
  return choices.filter((choice, i) => choice.id && choices.findIndex(other => other.id === choice.id) === i);
}
