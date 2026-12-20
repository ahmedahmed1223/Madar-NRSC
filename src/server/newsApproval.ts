import { correctionChoices, reviewedContentChanged } from '../shared/newsApproval';
import { newId } from '../shared/ids';
import type { NewsItem, User } from '../types';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead, stationBindingVisible } from './policy';
import { SyncReject } from './syncStampers';

export function reviewRecipient(db: NewsroomDatabase, user: User | undefined, item: NewsItem) {
  if (!user || user.isActive === false || user.deletedAt) return;
  const viewer = buildAuthContext(db, user, '');
  if (viewer.can('news.view') && canRead(viewer, 'news', item) &&
      stationBindingVisible(viewer, item.stationId, db.getRow('settings', 'singleton')?.d) &&
      viewer.moduleAllowed?.('news', item.stationId) !== false) return viewer;
}

/** Only the requested recipient ID and note come from the client. The canonical
 * receipt and completion are stamped in the same transaction as the story. */
export function stampEditorialReview(db: NewsroomDatabase, actor: AuthContext, before: NewsItem | undefined, after: NewsItem) {
  const now = new Date().toISOString();
  const prior = before?.revisionFollowup;
  const next = after.revisionFollowup;
  const last = after.workflowLogs?.at(-1);
  const user = actor.user;
  const changedBy = { id: user.id, name: user.fullName, role: user.role };
  const stamp = (comment: string) => {
    if (!before) return;
    after.workflowLogs = [...before.workflowLogs ?? [], {
      id: newId('log'), newsId: after.id, fromStatus: before.status, toStatus: after.status,
      timestamp: now, changedBy, comment,
    }];
    after.updatedAt = now;
  };
  if (!before) {
    delete after.revisionFollowup;
    delete after.urgentApprovalReason;
    return;
  }
  if (before.status === 'UNDER_REVIEW' && after.status === 'APPROVED') {
    if (after.urgentApprovalReason) stamp('استثناء عاجل من مسار التدقيق · ' + after.urgentApprovalReason.trim());
  } else if (before.status !== after.status) delete after.urgentApprovalReason;
  else after.urgentApprovalReason = before.urgentApprovalReason;
  if (reviewedContentChanged(before, after) || (after.status === 'UNDER_REVIEW' && before.status !== after.status)) {
    delete after.qualityCheck;
  }
  if (after.status === 'NEEDS_REVISION' && before.status !== after.status) {
    const userId = next && next.at !== prior?.at ? next.userId : before.authorId;
    const note = last?.toStatus === 'NEEDS_REVISION' && typeof last.comment === 'string' ? last.comment.trim() : '';
    if (!note || note.length > 2000) throw new SyncReject('FORBIDDEN', 'اكتب سبب الإعادة في ٢٠٠٠ حرف على الأكثر');
    if (typeof userId !== 'string' || !correctionChoices(before).some(choice => choice.id === userId)) {
      throw new SyncReject('FORBIDDEN', 'اختر الكاتب أو محرر الخبر المكلّف أو مدقّقه');
    }
    const recipient = reviewRecipient(db, db.getRow('users', userId)?.d, before);
    if (!recipient || !(recipient.can('news.edit_any') ||
        (recipient.can('news.edit_own') && (before.authorId === userId || before.deskAssignment?.userId === userId)) ||
        (before.qualityCheck?.byId === userId && recipient.can('news.review')))) {
      throw new SyncReject('FORBIDDEN', 'الموظف غير متاح لهذا الخبر أو خارج نطاق المحطة');
    }
    after.revisionFollowup = { userId, userName: recipient.user.fullName, requestedById: user.id, requestedByName: user.fullName, at: now, note };
    stamp(note);
    return;
  }
  after.revisionFollowup = prior;
  if (!prior || prior.completedAt) return;
  if (before.status !== after.status && after.status === 'UNDER_REVIEW') {
    if (prior.userId !== user.id || (!prior.receivedAt && user.id !== before.authorId)) throw new SyncReject('FORBIDDEN', 'يؤكد مسؤول التصحيح الاستلام ثم يعيد الخبر للمراجعة');
    after.revisionFollowup = { ...prior, completedAt: now, completedById: user.id };
    stamp('إنجاز التصحيح وإعادة الإرسال للمراجعة' + (last?.comment ? ' · ' + last.comment : ''));
  } else if (!prior.receivedAt && next?.receivedAt) {
    if (user.id !== prior.userId || before.status !== after.status || !reviewRecipient(db, user, before)) {
      throw new SyncReject('FORBIDDEN', 'تأكيد الاستلام لمسؤول التصحيح فقط');
    }
    after.revisionFollowup = { ...prior, receivedAt: now };
    stamp('تأكيد استلام ملاحظة التصحيح');
  }
}
