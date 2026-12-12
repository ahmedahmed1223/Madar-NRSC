import { reviewedNoticeRuleSchema, simulateTaskAutomation } from '../shared/automationSimulation';
import type { ReviewedTaskTarget } from '../shared/taskAutomationRuntime';
import type { EditorialTask } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import { readTaskRuleDrafts } from './taskAutomationDrafts';
import { rehearseRule } from './taskRuleRehearsal';

// Read the same explicit gate in the HTTP process and the scheduled worker. No production option.
export const reviewedTaskRunsEnabled = () => process.env.EXPERIMENTAL_TASK_REVIEWED_RUNS === '1' &&
  ['test', 'development', 'staging'].includes(process.env.NODE_ENV ?? '');

export function reviewedTaskPlan(db: NewsroomDatabase, actor: AuthContext, draftId: string, revision: number,
  target: ReviewedTaskTarget, now: Date, approving: boolean) {
  const latest = readTaskRuleDrafts(db, actor, approving).find(item => item.id === draftId)?.versions.at(-1);
  if (!latest || latest.revision !== revision) return;
  const parsed = reviewedNoticeRuleSchema.safeParse(latest.rule);
  if (!parsed.success) {
    if (approving) throw new BusinessWriteError(400, 'التشغيل لمرة واحدة متاح فقط لفرعي تنبيه داخلي بعد الموعد.');
    return;
  }
  const row = db.getRow('tasks', target.taskId);
  const task = row?.d as EditorialTask & { deletedAt?: string };
  if (!row || row.deleted || !task || task.deletedAt || task.id !== target.taskId || task.stationId !== actor.user.stationId ||
      (actor.user.departmentId && task.departmentId !== actor.user.departmentId) ||
      !canRead(actor, 'tasks', task, (collection, id) => db.getRow(collection, id)?.d)) return;
  const match = simulateTaskAutomation(parsed.data, { kind: parsed.data.event, occurredAt: now.toISOString() }, task,
    { canSimulateRules: true, canReadTask: true });
  if (match.status !== 'matched' || match.branch !== target.branch) return;
  const check = rehearseRule(db, actor, draftId, revision, task.id, row.v, match);
  if (check?.status !== 'completed' || check.cursor !== target.cursor) return;
  return { task, taskVersion: row.v, rule: parsed.data, match };
}
