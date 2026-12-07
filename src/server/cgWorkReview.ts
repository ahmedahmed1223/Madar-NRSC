import { Router } from 'express';
import { z } from 'zod';
import { taskAssigneeId } from '../shared/assignedWork';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { EditorialTask } from '../types';
import type { SyncService } from './sync';
import { BusinessWriteError } from './postgres/businessCommands';
import { recordAuditEntry } from './businessAudit';
import { departmentMemberStation, departmentsOf } from '../shared/departments';
import { cgWorkDecision } from '../shared/workLogScope';
import { completedTaskWorkLog } from '../shared/workLogCompletedWork';
import { recordWorkLogCompletion, workLogCompletionKey } from './workLogCompletions';
import { updateWorkReminders } from './workReminders';
import { moduleAllowed } from './moduleAccess';
import { notifyWorkLogDecision, notifyWorkLogPending } from './workLogNotices';

function allowedDecision(db: NewsroomDatabase, auth: AuthContext, task: EditorialTask) {
  if ((task as EditorialTask & { deletedAt?: string }).deletedAt) return undefined;
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const department = departments.find(item => item.id === task.departmentId);
  const stationId = department ? departmentMemberStation(task.stationId, department, departments) : task.stationId;
  if (!moduleAllowed(auth, 'tasks', stationId)) return undefined;
  return cgWorkDecision(auth, task, departments, settings);
}

type CgReviewInput =
  | { id: string; action?: 'approve'; version: number }
  | { id: string; action: 'reopen'; version: number; reason: string };

export function approveCgWork(db: NewsroomDatabase, auth: AuthContext, input: CgReviewInput, ip?: string) {
  const { id, action = 'approve', version } = input;
  db.serializeEditLock('tasks:' + id);
  const row = db.getRow('tasks', id);
  const task = row?.d as EditorialTask | undefined;
  const decision = task && allowedDecision(db, auth, task);
  if (!row || !task || !decision) throw new BusinessWriteError(404, 'الإنجاز غير متاح للمراجعة ضمن نطاق حسابك.');
  if (row.v !== version) throw new BusinessWriteError(409, 'تغيّرت حالة الإنجاز. حدّث المهمة قبل المحاولة.');
  if (decision !== action) throw new BusinessWriteError(409, 'لم يعد هذا الإجراء متاحًا للحالة الحالية.');
  const at = new Date().toISOString();
  const employee = taskAssigneeId(task)!;
  if (input.action === 'reopen') {
    const completion = completedTaskWorkLog(task);
    const pending: EditorialTask = {
      ...task, status: 'IN_REVIEW', completedAt: undefined,
      cgEvidence: { ...task.cgEvidence!, manual: true },
      statusHistory: [...(task.statusHistory ?? []), { status: 'IN_REVIEW', at, byId: auth.user.id, reason: input.reason }],
    };
    db.writeRow('tasks', id, pending, row.p, auth.user.id);
    updateWorkReminders(db, 'tasks', id, pending);
    if (completion) db.deleteRow('workLogCompletions', workLogCompletionKey(completion), auth.user.id);
    notifyWorkLogPending(db, employee, task.title + ' · ' + input.reason);
    recordAuditEntry(db, auth.user, 'CG_WORK_REOPENED', 'TASK', id, 'INFO', input.reason, ip);
    return { ok: true };
  }
  const completed: EditorialTask = { ...task, status: 'COMPLETED', completedAt: at,
    statusHistory: [...(task.statusHistory ?? []), { status: 'COMPLETED', at, byId: auth.user.id, reason: 'اعتماد مدير القسم لإنجاز الجرافيك' }] };
  db.writeRow('tasks', id, completed, row.p, auth.user.id);
  updateWorkReminders(db, 'tasks', id, completed);
  recordWorkLogCompletion(db, 'tasks', completed);
  notifyWorkLogDecision(db, employee, auth.user.id, 'approved', completed.title);
  recordAuditEntry(db, auth.user, 'CG_WORK_APPROVED', 'TASK', id, 'INFO', 'اعتماد إنجاز الجرافيك اليومي', ip);
  return { ok: true };
}

const versionSchema = z.number().int().positive();

export function cgWorkReviewRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get('/', (req, res) => {
    const list = db.listCollection('tasks')
      .map(row => ({ task: row.d as EditorialTask, version: row.v }))
      .filter(({ task }) => allowedDecision(db, req.auth!, task) === 'approve')
      .sort((a, b) => (b.task.createdAt ?? '').localeCompare(a.task.createdAt ?? '')).slice(0, 100);
    res.json({ rows: list.map(({ task, version }) => ({ id: task.id, version, title: task.title, area: task.cgEvidence?.area, employee: task.assigneeName, date: task.cgEvidence?.date,
      urgentCount: task.cgEvidence?.urgentIds.length, tickerPublished: task.cgEvidence?.tickerPublished, stationId: task.stationId })) });
  });
  router.post('/:id/approve', async (req, res) => {
    const parsed = z.object({ version: versionSchema }).safeParse(req.body ?? {});
    if (!parsed.success) { res.status(400).json({ error: 'حدّث قائمة الإنجازات قبل الاعتماد.' }); return; }
    const result = await sync.runBusiness(req.auth!, { kind: 'cgApprove', input: { id: req.params.id, version: parsed.data.version } }, req.ip);
    res.json(result);
  });
  router.post('/:id/reopen', async (req, res) => {
    const parsed = z.object({ version: versionSchema, reason: z.string().trim().min(1).max(1000) }).safeParse(req.body);
    if (!parsed.success) { res.status(400).json({ error: 'حدّث نسخة الإنجاز واكتب سبب إعادته للمراجعة.' }); return; }
    const result = await sync.runBusiness(req.auth!, { kind: 'cgApprove', input: {
      id: req.params.id, action: 'reopen', ...parsed.data,
    } }, req.ip);
    res.json(result);
  });
  return router;
}
