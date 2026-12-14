import { assignmentScope } from '../shared/assignmentScope';
import { departmentsOf } from '../shared/departments';
import { newId } from '../shared/ids';
import { evaluatePermission } from '../shared/rbac';
import type { NewsItem, User } from '../types';
import { type AuthContext, buildAuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { canRead, stationBindingVisible } from './policy';
import { SyncReject } from './syncStampers';

/** Called inside the story transaction. A receipt records a deliberate action,
 * never a notification delivery, opening the story or starting a review. */
export function applyDeskHandoff(db: NewsroomDatabase, actor: AuthContext, before: NewsItem | null, after: NewsItem) {
  const request = !!after.breakingRequest && !before?.breakingRequest;
  const assignment = after.deskAssignment?.userId !== before?.deskAssignment?.userId;
  const receipt = !!after.deskReceipt && !before?.deskReceipt;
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
    const departments = departmentsOf(settings);
    let count = 0;
    for (const { d: user } of db.listCollection('users')) {
      if (!user || user.id === actor.user.id ||
        !evaluatePermission(user, 'news.breaking_push', actor.roles, departments) || !scope(user)) continue;
      notify(user.id, `عاجل من الميدان · ${actor.user.fullName}`, true);
      count++;
    }
    after.deskAlertCount = count;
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
    after.deskAssignment = { userId: editor.id, userName: editor.fullName, at: now };
    delete after.deskReceipt;
    comment = `أُسند التحرير إلى ${editor.fullName}`;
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
