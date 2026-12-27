import { departmentHead, departmentsOf } from '../shared/departments';
import { canManageWorkLogScope } from '../shared/workLogScope';
import type { User } from '../types';
import { buildAuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { writeNotification } from './notifications';

type ReviewScope = { departmentId: string; stationId?: string; employeeId: string; employeeName: string };

export function notifyWorkLogReviewers(db: NewsroomDatabase, scope: ReviewScope, title: string, message: string) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const headId = departmentHead(scope.departmentId, departments);
  const eligible = (user: User) => {
    if (user.id === scope.employeeId || user.isActive === false || user.deletedAt) return false;
    const auth = buildAuthContext(db, user, '');
    return auth.can('tasks.view') && (auth.can('workLog.approve') || auth.can('workLog.return')) && moduleAllowed(auth, 'tasks', scope.stationId) &&
      canManageWorkLogScope(auth, scope, departments, settings);
  };
  const head = headId ? db.getRow('users', headId)?.d as User | undefined : undefined;
  const reviewers = head && eligible(head)
    ? [head]
    : db.listCollection('users').map(row => row.d as User).filter(eligible);
  for (const user of reviewers) {
    writeNotification(db, { userId: user.id, title, message: scope.employeeName + ' · ' + message,
      category: 'assignment', linkUrl: '/work-log-reports' });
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
