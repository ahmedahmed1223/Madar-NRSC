import { taskAssigneeId } from '../shared/assignedWork';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { moduleForLink } from '../shared/moduleAccess';
import { requiresAssignmentReceipt } from '../shared/notifications';
import { isTaskClosed } from '../shared/taskWorkflow';
import { buildAuthContext, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import type { User } from '../types';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';

const assignmentCollections = { tasks: 'tasks', cards: 'productionCards', requests: 'requests' } as const;

export function acknowledgeAssignmentNotice(db: NewsroomDatabase, sessionAuth: AuthContext, id: string) {
  if (!ENTITY_ID_PATTERN.test(id)) return null;
  return db.transaction(() => {
    const user = db.getRow('users', sessionAuth.user.id)?.d as User | undefined;
    if (!user || user.isActive === false || user.deletedAt) return null;
    const auth = buildAuthContext(db, user, sessionAuth.sessionId);
    const row = db.getRow('notifications', id);
    const notice = row?.d;
    if (!row || notice.userId !== auth.user.id || !requiresAssignmentReceipt(notice) || (notice.resolvedAt && !notice.acknowledgedAt)) return null;
    const path = typeof notice.linkUrl === 'string' ? notice.linkUrl : '';
    const module = moduleForLink(path);
    // Older informational notices may not have a work item; their own recipient can still acknowledge them.
    const match = /^\/(tasks|cards|requests)\/([^/?#]+)(?:[?#].*)?$/.exec(path);
    let target: any;
    if (match) {
      const collection = assignmentCollections[match[1] as keyof typeof assignmentCollections];
      let key: string;
      try { key = decodeURIComponent(match[2]); } catch { return null; }
      if (!ENTITY_ID_PATTERN.test(key)) return null;
      target = db.getRow(collection, key)?.d;
      const lookup = (c: CollectionName, rowId: string) => db.getRow(c, rowId)?.d;
      if (!target || target.deletedAt || !canRead(auth, collection, target, lookup)) return null;
      if (collection === 'tasks' && (taskAssigneeId(target) !== auth.user.id || isTaskClosed(target.status))) return null;
      if (collection === 'requests' && target.addressedToId !== auth.user.id) return null;
    }
    if (module && !moduleAllowed(auth, module, target?.stationId)) return null;

    if (notice.acknowledgedAt) {
      return { receipt: { id, userId: auth.user.id, acknowledgedAt: notice.acknowledgedAt as string }, changed: false };
    }
    const acknowledgedAt = new Date().toISOString();
    db.writeRow('notifications', id, { ...notice, isRead: true, acknowledgedAt }, row.p, auth.user.id);
    recordAuditEntry(db, auth.user, 'NOTIFICATION_ACKNOWLEDGED', 'notifications', id, 'INFO', 'أكد المستلم الاطلاع على إشعار التكليف العاجل.');
    return { receipt: { id, userId: auth.user.id, acknowledgedAt }, changed: true };
  });
}
