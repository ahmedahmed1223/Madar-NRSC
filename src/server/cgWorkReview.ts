import { Router } from 'express';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { EditorialTask, User } from '../types';
import { departmentsOf } from '../shared/departments';
import { canManageWorkLogScope } from '../shared/workLogScope';
import { recordWorkLogCompletion } from './workLogCompletions';
import { moduleAllowed } from './moduleAccess';
import { notifyWorkLogDecision } from './workLogNotices';

type Audit = (actor: User, action: string, entity: string, id: string, severity: string, details: string, ip?: string) => void;

export function cgWorkReviewRouter(db: NewsroomDatabase, audit: Audit, changed: () => void): Router {
  const router = Router();
  function canApprove(auth: AuthContext, task: EditorialTask) {
    if ((task as EditorialTask & { deletedAt?: string }).deletedAt || !auth.can('tasks.view') || !moduleAllowed(auth, 'tasks', task.stationId) || !task.cgOrigin || !task.cgEvidence?.manual
        || !task.assigneeId || task.assigneeId === auth.user.id || !task.departmentId) return false;
    const settings = db.getRow('settings', 'singleton')?.d;
    return canManageWorkLogScope(auth, { departmentId: task.departmentId, stationId: task.stationId },
      departmentsOf(settings), settings);
  }
  router.get('/', (req, res) => {
    const list = db.listCollection('tasks').map(row => row.d as EditorialTask)
      .filter(task => task.status === 'IN_REVIEW' && canApprove(req.auth!, task))
      .sort((a, b) => (b.createdAt ?? '').localeCompare(a.createdAt ?? '')).slice(0, 100);
    res.json({ rows: list.map(task => ({ id: task.id, title: task.title, area: task.cgEvidence?.area, employee: task.assigneeName, date: task.cgEvidence?.date,
      urgentCount: task.cgEvidence?.urgentIds.length, tickerPublished: task.cgEvidence?.tickerPublished, stationId: task.stationId })) });
  });
  router.post('/:id/approve', (req, res) => {
    const auth = req.auth!;
    const id = req.params.id;
    const approved = db.transaction(() => {
      const row = db.getRow('tasks', id);
      const task = row?.d as EditorialTask | undefined;
      if (!row || !task || !canApprove(auth, task)) return false;
      if (task.status === 'COMPLETED') return 'unchanged';
      if (task.status !== 'IN_REVIEW') return false;
      const at = new Date().toISOString();
      const completed: EditorialTask = { ...task, status: 'COMPLETED', completedAt: at,
        statusHistory: [...(task.statusHistory ?? []), { status: 'COMPLETED', at, byId: auth.user.id, reason: 'اعتماد مدير القسم لإنجاز الجرافيك' }] };
      db.writeRow('tasks', id, completed, row.p, auth.user.id);
      recordWorkLogCompletion(db, 'tasks', completed);
      notifyWorkLogDecision(db, completed.assigneeId!, auth.user.id, 'approved', completed.title);
      audit(auth.user, 'CG_WORK_APPROVED', 'TASK', id, 'INFO', 'اعتماد إنجاز الجرافيك اليومي', req.ip);
      return 'approved';
    });
    if (!approved) { res.status(404).json({ error: 'الإنجاز غير متاح للمراجعة ضمن نطاق حسابك.' }); return; }
    if (approved === 'approved') changed();
    res.json({ ok: true });
  });
  return router;
}
