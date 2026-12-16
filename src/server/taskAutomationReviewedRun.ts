import { reviewedNoticeRuleSchema, simulateTaskAutomation } from '../shared/automationSimulation';
import type { ReviewedTaskTarget, TaskAutomationPublication, TaskAutomationInboxItem } from '../shared/taskAutomationRuntime';
import type { EditorialTask } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import { readTaskRuleDrafts } from './taskAutomationDrafts';
import { rehearseRule } from './taskRuleRehearsal';
import { canActAtTaskStation, taskAutomationActor, taskAutomationInScope, taskAutomationOwner, taskAutomationPublicationActive } from './taskAutomationRuntimePolicy';

// Read the same explicit gate in the HTTP process and the scheduled worker. No production option.
export const reviewedTaskRunsEnabled = () => process.env.EXPERIMENTAL_TASK_REVIEWED_RUNS === '1' &&
  ['test', 'development', 'staging'].includes(process.env.NODE_ENV ?? '');

function eligible(db: NewsroomDatabase, actor: AuthContext, task: EditorialTask) {
  return canActAtTaskStation(db, actor, task) &&
    canRead(actor, 'tasks', task, (collection, id) => db.getRow(collection, id)?.d);
}

function approversStillEligible(db: NewsroomDatabase, publication: TaskAutomationPublication, task: EditorialTask) {
  const target = publication.reviewed;
  if (!target || target.targetStationId !== task.stationId || target.rejectedBy || !taskAutomationInScope(publication, task)) return false;
  const participants = new Set([publication.ownerId]);
  for (const stamp of [target.reviewer, target.finalApprover]) {
    if (!stamp) continue;
    if (participants.has(stamp.userId)) return false;
    participants.add(stamp.userId);
    const actor = taskAutomationActor(db, stamp.userId);
    if (!actor || !eligible(db, actor, task)) return false;
  }
  if (target.stage === 'review') return !target.reviewer && !target.finalApprover;
  if (target.stage === 'final') return !!target.reviewer && !target.finalApprover;
  return target.stage === 'approved' && !!target.reviewer && !!target.finalApprover;
}

export function reviewedTaskPlan(db: NewsroomDatabase, actor: AuthContext, draftId: string, revision: number,
  target: ReviewedTaskTarget, now: Date, approving: boolean, publication?: TaskAutomationPublication, hold = true) {
  if (!approving && publication?.reviewed?.stage !== 'approved') return;
  const latest = readTaskRuleDrafts(db, actor, hold).find(item => item.id === draftId)?.versions.at(-1);
  if (!latest || latest.revision !== revision) return;
  const parsed = reviewedNoticeRuleSchema.safeParse(latest.rule);
  if (!parsed.success) {
    if (approving) throw new BusinessWriteError(400, 'التشغيل لمرة واحدة متاح فقط لفرعي تنبيه داخلي بعد الموعد.');
    return;
  }
  const row = db.getRow('tasks', target.taskId);
  const task = row?.d as EditorialTask & { deletedAt?: string };
  if (!row || row.deleted || !task || task.deletedAt || task.id !== target.taskId || !eligible(db, actor, task)) return;
  if (publication && (publication.reviewed?.taskVersion !== row.v ||
      JSON.stringify(parsed.data) !== JSON.stringify(publication.rule) ||
      !approversStillEligible(db, publication, task))) return;
  const match = simulateTaskAutomation(parsed.data, { kind: parsed.data.event, occurredAt: now.toISOString() }, task,
    { canSimulateRules: true, canReadTask: true });
  if (match.status !== 'matched' || match.branch !== target.branch) return;
  const check = rehearseRule(db, actor, draftId, revision, task.id, row.v, match);
  if (check?.status !== 'completed' || check.cursor !== target.cursor) return;
  return { task, taskVersion: row.v, rule: parsed.data, match };
}

// Always resolve the private rehearsal as its owner. A reviewer only sees the chosen effects.
export function pendingTaskDecision(db: NewsroomDatabase, actor: AuthContext, publication: TaskAutomationPublication,
  now: Date, hold = false) {
  const target = publication.reviewed;
  if (!target || (target.stage !== 'review' && target.stage !== 'final') || !target.targetStationId ||
      !taskAutomationPublicationActive(publication, now.getTime()) || actor.user.id === publication.ownerId ||
      actor.user.id === target.reviewer?.userId) return;
  const task = db.getRow('tasks', target.taskId)?.d as EditorialTask | undefined;
  if (!task || task.stationId !== target.targetStationId || !eligible(db, actor, task)) return;
  const owner = taskAutomationOwner(db, publication);
  if (!owner) return;
  const plan = reviewedTaskPlan(db, owner, publication.draftId, publication.revision, target, now, true, publication, hold);
  if (!plan) return;
  const item: TaskAutomationInboxItem = {
    publicationId: publication.id, draftId: publication.draftId, revision: publication.revision,
    ownerId: publication.ownerId, reviewerId: target.reviewer?.userId, stage: target.stage,
    taskId: target.taskId, targetStationId: target.targetStationId, expiresAt: publication.expiresAt,
    targetDepartmentId: target.targetDepartmentId,
    branch: target.branch, actions: target.branch === 'then' ? plan.rule.actions : plan.rule.otherwiseActions,
  };
  return { item, task: plan.task };
}
