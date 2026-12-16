import { assignmentScope } from '../shared/assignmentScope';
import { canRequestBreaking } from '../shared/newsWorkflow';
import { fieldDispatchFingerprint } from '../shared/fieldDispatch';
import { newId } from '../shared/ids';
import { cancelDeskEscalations, routeFieldDesk } from './fieldDeskRouting';
import type { NewsItem, User } from '../types';
import { type AuthContext, buildAuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead, stationBindingVisible } from './policy';
import { SyncReject } from './syncStampers';

/** A lost response retries the same create without a base version. Only return
 * the original field submission, never update it or notify the desk twice.
 * The server stamps the request clock, workflow and audience on first commit. */
export function sameFieldDispatch(actor: AuthContext, saved: NewsItem, incoming: Partial<NewsItem>): boolean {
  const id = actor.user.id;
  if (!actor.can('news.create') || !canRequestBreaking(actor.can) || saved.deletedAt ||
    saved.authorId !== id || incoming.authorId !== id ||
    incoming.breakingRequest?.byId !== id ||
    saved.stationId !== actor.user.stationId || saved.deskAlertCount == null ||
    incoming.status !== 'UNDER_REVIEW' || incoming.content || incoming.isBreaking) return false;
  if (saved.fieldDispatchFingerprint) return saved.fieldDispatchFingerprint === fieldDispatchFingerprint(incoming);
  if (saved.breakingRequest?.byId !== id || saved.status !== 'UNDER_REVIEW' || saved.content || saved.isBreaking) return false;
  const fields = ['id', 'title', 'shortTitle', 'summary', 'locationName', 'eventDate', 'categoryId',
    'sourceId', 'priority', 'mediaIds', 'internalNotes', 'keywords'] as const;
  return fields.every(key => JSON.stringify(saved[key]) === JSON.stringify(incoming[key]));
}

/** Called inside the story transaction. A receipt records a deliberate action,
 * never a notification delivery, opening the story or starting a review. */
export function applyDeskHandoff(db: NewsroomDatabase, actor: AuthContext, before: NewsItem | null, after: NewsItem) {
  const request = !!after.breakingRequest && !before?.breakingRequest;
  const assignment = after.deskAssignment?.userId !== before?.deskAssignment?.userId;
  const receipt = !!after.deskReceipt && !before?.deskReceipt;
  if (before?.breakingRequest && (receipt || !after.breakingRequest || after.status !== 'UNDER_REVIEW')) {
    cancelDeskEscalations(db, before);
  }
  if (!request && !assignment && !receipt) return;

  const settings = db.getRow('settings', 'singleton')?.d;
  const station = after.stationId ?? (request ? actor.user.stationId : undefined);
  const now = new Date().toISOString();
  const scope = (recipient: User | undefined) => {
    if (!recipient || recipient.isActive === false || recipient.deletedAt) return;
    const auth = buildAuthContext(db, recipient, '');
    if (canRead(auth, 'news', after) && stationBindingVisible(auth, station, settings) &&
      auth.moduleAllowed?.('news', station) !== false) return auth;
  };
  const notify = (userId: string, title: string, urgent = false) => {
    writeNotification(db, {
      userId, title, category: 'news', senderId: actor.user.id, urgent,
      message: after.title, linkUrl: `/news/${encodeURIComponent(after.id)}`,
    });
  };
  if (request) {
    const notified = routeFieldDesk(db, after, settings);
    for (const id of notified) notify(id, `عاجل من الميدان · ${actor.user.fullName}`, true);
    after.deskAlertCount = notified.size;
    if (!before && !after.content) after.fieldDispatchFingerprint = fieldDispatchFingerprint(after);
  }
  if (!before) return;
  let comment: string;
  if (assignment) {
    const editorId = after.deskAssignment?.userId;
    const editor = typeof editorId === 'string' ? db.getRow('users', editorId)?.d : undefined;
    const auth = scope(editor);
    if (!editor || !auth || (!auth.can('news.edit_own') && !auth.can('news.edit_any')) ||
      assignmentScope(actor.user, settings).errorFor(editor)) {
      throw new SyncReject('FORBIDDEN', 'المحرر غير متاح لهذا الخبر أو خارج نطاق الإسناد');
    }
    const reason = typeof after.deskAssignment?.reason === 'string' ? after.deskAssignment.reason.trim().slice(0, 300) : '';
    after.deskAssignment = { userId: editor.id, userName: editor.fullName, at: now, ...(reason && { reason }) };
    delete after.deskReceipt;
    comment = [`أُسند التحرير إلى ${editor.fullName}`, reason].filter(Boolean).join(' · ');
    if (editor.id !== actor.user.id) notify(editor.id, 'خبر بانتظار استلامك للتحرير');
  } else if (receipt) {
    after.deskReceipt = { userId: actor.user.id, userName: actor.user.fullName, at: now };
    comment = 'تأكيد استلام الخبر للتحرير';
    if (before.authorId !== actor.user.id && scope(db.getRow('users', before.authorId)?.d)) {
      notify(before.authorId, `أكّد ${actor.user.fullName} استلام خبرك`);
    }
  } else return;
  after.workflowLogs = [...(before.workflowLogs ?? []), {
    id: newId('log'), newsId: after.id, action: assignment ? 'DESK_ASSIGNED' : 'DESK_RECEIVED',
    fromStatus: before.status, toStatus: after.status, timestamp: now, comment,
    changedBy: { id: actor.user.id, name: actor.user.fullName, role: actor.user.role },
  }];
  after.updatedAt = now;
}
