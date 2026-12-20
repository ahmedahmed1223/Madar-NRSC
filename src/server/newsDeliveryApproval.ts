import { createHash } from 'node:crypto';
import { reviewedContentChanged } from '../shared/newsApproval';
import type { NewsItem } from '../types';
import type { NewsroomDatabase } from './db';

const approvalKey = (id: string) => 'newsDeliveryApproval:' + id;
// Kept outside the editable story. Imported approvedBy* fields and workflow logs
// are not proof that a person reviewed this copy for external distribution.
const signature = (news: NewsItem) => createHash('sha256').update(JSON.stringify([
  news.id, news.stationId, news.authorId, news.title, news.summary, news.content, !!news.isBreaking,
  news.sourceId, news.sourceName, news.wireId, news.embargoUntil,
])).digest('hex');

export function deliveryApproved(db: NewsroomDatabase, item: NewsItem) {
  try {
    const raw = db.getMeta(approvalKey(item.id));
    if (!raw) return false;
    const stamp = JSON.parse(raw);
    return typeof stamp.by === 'string' && !!stamp.by && Number.isFinite(stamp.at) && stamp.signature === signature(item);
  } catch { return false; }
}

export function stampDeliveryApproval(db: NewsroomDatabase, item: NewsItem, by: string) {
  db.setMeta(approvalKey(item.id), JSON.stringify({ by, at: Date.now(), signature: signature(item) }));
}

export function revokeDeliveryApproval(db: NewsroomDatabase, id: string) {
  db.deleteMeta(approvalKey(id));
}

/** Called only after a successful policy check, in the same transaction as the story write. */
export function syncDeliveryApproval(db: NewsroomDatabase, before: NewsItem | undefined, after: NewsItem, actorId: string) {
  if (before?.status === 'UNDER_REVIEW' && after.status === 'APPROVED' && !before.deletedAt && !after.deletedAt) {
    stampDeliveryApproval(db, after, actorId);
  } else if (before && ['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(before.status) &&
    (after.deletedAt || !['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(after.status) ||
      reviewedContentChanged(before, after) || signature(before) !== signature(after))) {
    revokeDeliveryApproval(db, after.id);
  }
}
