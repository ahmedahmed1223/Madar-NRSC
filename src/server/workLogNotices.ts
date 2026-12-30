import { taskAssigneeId } from '../shared/assignedWork';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { departmentHead, departmentMemberStation, departmentsOf } from '../shared/departments';
import { canManageWorkLogScope, cgWorkDecision } from '../shared/workLogScope';
import type { EditorialTask, User } from '../types';
import { buildAuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { writeNotification } from './notifications';
import { canRead } from './policy';

type ReviewScope = { departmentId: string; stationId?: string; employeeId: string; employeeName: string };
type ReviewTarget = { task: EditorialTask } | { entryId: string };

export function notifyWorkLogReviewers(db: NewsroomDatabase, scope: ReviewScope, title: string, message: string, target?: ReviewTarget) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const department = departments.find(item => item.id === scope.departmentId);
  const stationId = department ? departmentMemberStation(scope.stationId, department, departments) : scope.stationId;
  const headId = departmentHead(scope.departmentId, departments);
  const task = target && 'task' in target ? target.task : undefined;
  let linkUrl = '/work-log-reports';
  if (target) {
    const id = 'task' in target ? target.task.id : target.entryId;
    if (!ENTITY_ID_PATTERN.test(id) || id === '.' || id === '..') return;
    if (task) {
      if (taskAssigneeId(task) !== scope.employeeId || task.stationId !== scope.stationId || task.departmentId !== scope.departmentId) return;
      linkUrl = '/tasks/' + encodeURIComponent(id);
    } else {
      const entry = db.getRow('workLogEntries', id)?.d;
      if (!entry || entry.deletedAt || entry.status !== 'pending' || entry.employeeId !== scope.employeeId ||
          entry.departmentId !== scope.departmentId || entry.stationId !== scope.stationId) return;
      linkUrl += '/' + encodeURIComponent(id);
    }
  }
  const eligible = (user: User) => {
    if (user.id === scope.employeeId || user.isActive === false || user.deletedAt) return false;
    const auth = buildAuthContext(db, user, '');
    if (!moduleAllowed(auth, 'tasks', stationId)) return false;
    // A graphics notification opens a live task. Returning manual entries alone does not authorize its approval.
    if (task) return cgWorkDecision(auth, task, departments, settings) === 'approve' &&
      canRead(auth, 'tasks', task, (collection, id) => db.getRow(collection, id)?.d);
    return auth.can('tasks.view') && (auth.can('workLog.approve') || auth.can('workLog.return')) &&
      canManageWorkLogScope(auth, scope, departments, settings);
  };
  const head = headId ? db.getRow('users', headId)?.d as User | undefined : undefined;
  const reviewers = head && eligible(head)
    ? [head]
    : db.listCollection('users').map(row => row.d as User).filter(eligible);
  for (const user of reviewers) {
    writeNotification(db, { userId: user.id, title, message: scope.employeeName + ' · ' + message,
      category: 'assignment', linkUrl });
  }
}

export function notifyWorkLogDecision(
  db: NewsroomDatabase, userId: string, reviewerId: string, decision: 'approved' | 'returned', message: string,
) {
  const user = db.getRow('users', userId)?.d as User | undefined;
  if (!user || user.isActive === false || user.deletedAt) return;
  writeNotification(db, { userId, senderId: reviewerId, category: 'assignment',
    title: decision === 'approved' ? 'اعتُمد إنجازك' : 'أُعيد إنجازك للتعديل', message, linkUrl: '/work-log' });
}

export function notifyWorkLogPending(db: NewsroomDatabase, userId: string, message: string) {
  writeNotification(db, { userId, category: 'assignment', linkUrl: '/work-log',
    title: 'إنجازك بانتظار اعتماد القسم', message });
}
