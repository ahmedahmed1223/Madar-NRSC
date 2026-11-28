import type { EditorialTask } from '../types';
import { isTaskClosed, normalizeTaskStatus, taskOverdueMs } from '../shared/taskWorkflow';
import { statusLabel } from '../shared/labels';
import { isStepOpen, isStepOwnLate, stepStatusName, stepTypeName, type CardStep, type ProductionCard, type StepType } from '../shared/productionCards';
import { isRequestClosed, requestStatusName, requestTypeOf } from '../shared/production';
import type { PersonalTask } from '../shared/personalTasks';
import { matchesQuery } from '../shared/search';
import { isMyTask } from './taskBoard';

export type UnifiedWorkSource = 'TASK' | 'CARD_STEP' | 'REQUEST' | 'PERSONAL_TASK';

export const UNIFIED_SOURCE_LABELS: Record<UnifiedWorkSource, string> = {
  TASK: 'مهمة',
  CARD_STEP: 'خطوة تكليف',
  REQUEST: 'طلب قسم',
  PERSONAL_TASK: 'مهمة شخصية',
};

export interface UnifiedWorkItem {
  key: string;
  source: UnifiedWorkSource;
  sourceLabel: string;
  id: string;
  title: string;
  subtitle?: string;
  statusLabel: string;
  urgent: boolean;
  overdue: boolean;
  blocked: boolean;
  claimable?: boolean;
  dueAt?: string;
  path: string;
  /** Present when source === 'TASK' so TasksView can open the drawer directly. */
  taskId?: string;
}

export interface UnifiedWorkEnabledModules {
  tasks: boolean;
  assignments: boolean;
  requests: boolean;
  personalTasks: boolean;
}

export interface UnifiedWorkInput {
  userId: string;
  departmentId?: string;
  now: number;
  /** Strictly controls which modules are included — disabled modules are never emitted. */
  enabledModules: UnifiedWorkEnabledModules;
  assignedOnly?: boolean;
  tasks: EditorialTask[];
  cards: ProductionCard[];
  stepTypes: StepType[];
  canClaimStepFn?: (step: CardStep) => boolean;
  requests: any[];
  personalTasks: PersonalTask[];
  searchQuery?: string;
}

const isPastIso = (iso: string | undefined, now: number) => {
  if (!iso) return false;
  const ts = Date.parse(iso.length === 10 ? `${iso}T23:59:59` : iso);
  return Number.isFinite(ts) && ts < now;
};

const deadlineTs = (iso?: string) => {
  if (!iso) return Infinity;
  const ts = Date.parse(iso.length === 10 ? `${iso}T23:59:59` : iso);
  return Number.isFinite(ts) ? ts : Infinity;
};

/**
 * Builds a unified work stream across tasks, assignment steps, requests, and personal tasks,
 * strictly respecting module availability and sorting by urgency and deadline.
 */
export function buildUnifiedWorkItems(input: UnifiedWorkInput): UnifiedWorkItem[] {
  const {
    userId,
    departmentId,
    now,
    enabledModules,
    assignedOnly = false,
    tasks,
    cards,
    stepTypes,
    canClaimStepFn,
    requests,
    personalTasks,
    searchQuery = '',
  } = input;

  const items: UnifiedWorkItem[] = [];

  if (enabledModules.tasks) {
    for (const task of tasks) {
      if ((task as EditorialTask & { deletedAt?: string }).deletedAt) continue;
      const status = normalizeTaskStatus(task.status);
      if (isTaskClosed(status)) continue;
      if (!isMyTask(task, userId)) continue;
      const overdue = taskOverdueMs(task, now) > 0;
      const urgent = task.priority === 'URGENT' || task.priority === 'CRITICAL';
      items.push({
        key: `task:${task.id}`,
        source: 'TASK',
        sourceLabel: UNIFIED_SOURCE_LABELS.TASK,
        id: task.id,
        taskId: task.id,
        title: task.title,
        subtitle: task.description?.trim() || undefined,
        statusLabel: statusLabel(status, 'task'),
        urgent,
        overdue,
        blocked: status === 'BLOCKED',
        dueAt: task.dueDate,
        path: `/tasks/${encodeURIComponent(task.id)}`,
      });
    }
  }

  if (enabledModules.assignments) {
    for (const card of cards) {
      if (card.deletedAt || card.status !== 'OPEN') continue;
      for (const step of card.steps || []) {
        if (!isStepOpen(step)) continue;
        const mine = step.assigneeId === userId;
        const claimable = !mine && !assignedOnly && !!(step.stationId || step.departmentId) && !!canClaimStepFn?.(step);
        if (!mine && !claimable) continue;
        const dueAt = step.dueAt || card.dueAt || card.airAt;
        items.push({
          key: `card:${card.id}:${step.id}`,
          source: 'CARD_STEP',
          sourceLabel: claimable ? 'خطوة متاحة للاستلام' : UNIFIED_SOURCE_LABELS.CARD_STEP,
          id: card.id,
          title: step.title ? `${card.title} — ${step.title}` : card.title,
          subtitle: stepTypeName(stepTypes, step.type),
          statusLabel: stepStatusName(step.status),
          urgent: card.priority === 'URGENT',
          overdue: isStepOwnLate(card, step, now),
          blocked: step.status === 'BLOCKED',
          claimable,
          dueAt,
          path: `/cards/${encodeURIComponent(card.id)}`,
        });
      }
    }
  }

  if (enabledModules.requests && !assignedOnly) {
    for (const req of requests) {
      if (req.deletedAt || isRequestClosed(req.status)) continue;
      const direct = req.assigneeId === userId || req.addressedToId === userId;
      const deptQueue = !req.assigneeId && !!departmentId && req.departmentId === departmentId;
      if (!direct && !deptQueue) continue;
      const typeName = requestTypeOf(req.type)?.name;
      items.push({
        key: `request:${req.id}`,
        source: 'REQUEST',
        sourceLabel: UNIFIED_SOURCE_LABELS.REQUEST,
        id: req.id,
        title: typeName ? `${typeName}: ${req.title}` : req.title,
        subtitle: req.description?.trim() || undefined,
        statusLabel: requestStatusName(req.status),
        urgent: req.priority === 'URGENT',
        overdue: isPastIso(req.dueAt, now),
        blocked: false,
        claimable: !direct && deptQueue,
        dueAt: req.dueAt,
        path: `/requests/${encodeURIComponent(req.id)}`,
      });
    }
  }

  if (enabledModules.personalTasks && !assignedOnly) {
    for (const pt of personalTasks) {
      if (pt.ownerId !== userId || pt.completed) continue;
      items.push({
        key: `personal:${pt.id}`,
        source: 'PERSONAL_TASK',
        sourceLabel: UNIFIED_SOURCE_LABELS.PERSONAL_TASK,
        id: pt.id,
        title: pt.title,
        subtitle: pt.notes?.trim() || undefined,
        statusLabel: 'مفتوحة',
        urgent: false,
        overdue: isPastIso(pt.dueAt, now),
        blocked: false,
        dueAt: pt.dueAt,
        path: `/personal-tasks/${encodeURIComponent(pt.id)}`,
      });
    }
  }

  const filtered = searchQuery.trim()
    ? items.filter((item) => matchesQuery(searchQuery, item.title, item.subtitle, item.sourceLabel, item.statusLabel))
    : items;

  return filtered.sort((a, b) => {
    const claimCmp = Number(!!a.claimable) - Number(!!b.claimable);
    if (claimCmp !== 0) return claimCmp;
    const hotA = a.urgent || a.overdue || a.blocked ? 0 : 1;
    const hotB = b.urgent || b.overdue || b.blocked ? 0 : 1;
    if (hotA !== hotB) return hotA - hotB;
    const urgentCmp = Number(b.urgent) - Number(a.urgent);
    if (urgentCmp !== 0) return urgentCmp;
    const overdueCmp = Number(b.overdue) - Number(a.overdue);
    if (overdueCmp !== 0) return overdueCmp;
    const blockedCmp = Number(b.blocked) - Number(a.blocked);
    if (blockedCmp !== 0) return blockedCmp;
    const dA = deadlineTs(a.dueAt);
    const dB = deadlineTs(b.dueAt);
    if (dA !== dB) return dA < dB ? -1 : 1;
    return a.title.localeCompare(b.title, 'ar');
  });
}
