import { Router } from 'express';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { EditorialTask } from '../types';
import type { SyncService } from './sync';
import { BusinessWriteError } from './postgres/businessCommands';
import { recordAuditEntry } from './businessAudit';
import { departmentsOf } from '../shared/departments';
import { canManageWorkLogScope } from '../shared/workLogScope';
import { recordWorkLogCompletion } from './workLogCompletions';
import { moduleAllowed } from './moduleAccess';
import { notifyWorkLogDecision } from './workLogNotices';

function canApprove(db: NewsroomDatabase, auth: AuthContext, task: EditorialTask) {
  if ((task as EditorialTask & { deletedAt?: string }).deletedAt || !auth.can('tasks.view') || !moduleAllowed(auth, 'tasks', task.stationId) || !task.cgOrigin || !task.cgEvidence?.manual
      || !task.assigneeId || task.assigneeId === auth.user.id || !task.departmentId) return false;
  const settings = db.getRow('settings', 'singleton')?.d;
  return canManageWorkLogScope(auth, { departmentId: task.departmentId, stationId: task.stationId },
    departmentsOf(settings), settings);
}

export function approveCgWork(db: NewsroomDatabase, auth: AuthContext, { id }: { id: string }, ip?: string) {
  const row = db.getRow('tasks', id);
  const task = row?.d as EditorialTask | undefined;
  if (!row || !task || !canApprove(db, auth, task) || !['IN_REVIEW', 'COMPLETED'].includes(task.status)) {
    throw new BusinessWriteError(404, 'الإنجاز غير متاح للمراجعة ضمن نطاق حسابك.');
  }
  if (task.status === 'COMPLETED') return { ok: true };
  const at = new Date().toISOString();
  const completed: EditorialTask = { ...task, status: 'COMPLETED', completedAt: at,
    statusHistory: [...(task.statusHistory ?? []), { status: 'COMPLETED', at, byId: auth.user.id, reason: 'اعتماد مدير القسم لإنجاز الجرافيك' }] };
  db.writeRow('tasks', id, completed, row.p, auth.user.id);
  recordWorkLogCompletion(db, 'tasks', completed);
  notifyWorkLogDecision(db, completed.assigneeId!, auth.user.id, 'approved', completed.title);
  recordAuditEntry(db, auth.user, 'CG_WORK_APPROVED', 'TASK', id, 'INFO', 'اعتماد إنجاز الجرافيك اليومي', ip);
  return { ok: true };
}

export function cgWorkReviewRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get('/', (req, res) => {
    const list = db.listCollection('tasks').map(row => row.d as EditorialTask)
      .filter(task => task.status === 'IN_REVIEW' && canApprove(db, req.auth!, task))
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).slice(0, 100);
    res.json({ rows: list.map(task => ({ id: task.id, title: task.title, area: task.cgEvidence?.area, employee: task.assigneeName, date: task.cgEvidence?.date,
      urgentCount: task.cgEvidence?.urgentIds.length, tickerPublished: task.cgEvidence?.tickerPublished, stationId: task.stationId })) });
  });
  router.post('/:id/approve', async (req, res) => {
    const result = await sync.runBusiness(req.auth!, { kind: 'cgApprove', input: { id: req.params.id } }, req.ip);
    res.json(result);
  });
  return router;
}
