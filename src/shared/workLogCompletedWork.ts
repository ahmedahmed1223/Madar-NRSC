import { taskAssigneeId } from './assignedWork';
import { normalizeTaskStatus } from './taskWorkflow';
import type { EditorialTask } from '../types';
import type { CardLogEntry } from './productionCards';
import type { WorkLogSource } from './workLogBatch';

export interface CompletedWorkLogItem {
  id: string;
  employeeId: string;
  title: string;
  completedAt: string;
  workDate?: string;
  departmentId?: string;
  stationId?: string;
  source: WorkLogSource;
  stepId?: string;
  reviewStatus?: 'approved';
}

export function completedTaskWorkLog(task: EditorialTask): CompletedWorkLogItem | null {
  const employeeId = taskAssigneeId(task);
  if (normalizeTaskStatus(task.status) !== 'COMPLETED' || !task.completedAt || !employeeId) return null;
  return {
    id: `task:${task.id}`,
    employeeId,
    title: task.title,
    completedAt: task.completedAt,
    workDate: (task as EditorialTask & { workDate?: string }).workDate || task.cgEvidence?.date,
    ...(task.cgOrigin && task.cgEvidence?.manual && { reviewStatus: 'approved' as const }),
    departmentId: task.departmentId,
    stationId: task.stationId,
    source: { kind: task.cgOrigin === 'cgBulletin' || task.cgOrigin === 'cgDaily' ? task.cgOrigin : 'task', id: task.id },
  };
}

type CompletedStepSource = {
  id: string;
  status: string;
  title?: string;
  doneAt?: string;
  doneById?: string;
  assigneeId?: string;
  departmentId?: string;
  stationId?: string;
};

export function reviewedStepDelivery(log: readonly CardLogEntry[] | undefined, stepId: string, completedAt: string) {
  // The approval and the delivery are distinct server-stamped events. Read the
  // final delivery immediately preceding this particular approval, not a later resubmission.
  if (!log) return;
  let accepted = false;
  for (let index = log.length - 1; index >= 0; index--) {
    const entry = log[index];
    if (entry.stepId !== stepId) continue;
    if (!accepted) {
      accepted = entry.kind === 'STEP' && entry.at === completedAt &&
        entry.fromStatus === 'IN_REVIEW' && entry.toStatus === 'DONE';
      continue;
    }
    if (entry.kind === 'STEP' && (entry.toStatus === 'DONE' || entry.fromStatus === 'IN_REVIEW')) break;
    if (entry.delivery === 'FINAL' && entry.byId) return entry;
  }
}

export function completedCardStepWorkLog(
  card: { id: string; title: string; log?: CardLogEntry[] },
  step: CompletedStepSource,
): CompletedWorkLogItem | null {
  if (step.status !== 'DONE' || !step.doneAt) return null;
  const delivery = reviewedStepDelivery(card.log, step.id, step.doneAt);
  const employeeId = delivery?.byId || step.doneById || step.assigneeId;
  if (!employeeId) return null;
  return {
    id: `productionCard:${card.id}:${step.id}`,
    employeeId,
    title: step.title || card.title,
    completedAt: step.doneAt,
    departmentId: step.departmentId,
    stationId: delivery?.stationId || step.stationId,
    ...(delivery && { reviewStatus: 'approved' as const }),
    source: { kind: 'productionCard', id: card.id },
    stepId: step.id,
  };
}

export interface PendingCgWorkLogItem {
  id: string;
  activityAt?: string;
  employeeId: string;
  title: string;
  workDate: string;
  departmentId?: string;
  stationId?: string;
  kind: 'cgBulletin' | 'cgDaily';
}

export function pendingCgWorkLog(task: EditorialTask & { deletedAt?: string }): PendingCgWorkLogItem | null {
  const employeeId = taskAssigneeId(task);
  if (task.deletedAt || !employeeId || task.status !== 'IN_REVIEW' || !task.cgEvidence?.manual || !task.cgOrigin) return null;
  return { id: task.id, employeeId, title: task.title, workDate: task.cgEvidence.date, activityAt: task.createdAt,
    departmentId: task.departmentId, stationId: task.stationId, kind: task.cgOrigin };
}
