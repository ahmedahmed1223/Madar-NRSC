import { taskAssigneeId } from './assignedWork';
import { normalizeTaskStatus } from './taskWorkflow';
import type { EditorialTask } from '../types';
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

export function completedCardStepWorkLog(
  card: { id: string; title: string },
  step: CompletedStepSource,
): CompletedWorkLogItem | null {
  const employeeId = step.doneById || step.assigneeId;
  if (step.status !== 'DONE' || !step.doneAt || !employeeId) return null;
  return {
    id: `productionCard:${card.id}:${step.id}`,
    employeeId,
    title: step.title || card.title,
    completedAt: step.doneAt,
    departmentId: step.departmentId,
    stationId: step.stationId,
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
