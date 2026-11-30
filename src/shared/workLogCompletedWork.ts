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
}

export function completedTaskWorkLog(task: EditorialTask): CompletedWorkLogItem | null {
  const employeeId = taskAssigneeId(task);
  if (normalizeTaskStatus(task.status) !== 'COMPLETED' || !task.completedAt || !employeeId) return null;
  return {
    id: `task:${task.id}`,
    employeeId,
    title: task.title,
    completedAt: task.completedAt,
    workDate: task.cgEvidence?.date,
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
