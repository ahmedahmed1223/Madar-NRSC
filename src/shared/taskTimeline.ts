import type { EditorialTask } from '../types';
import { taskAssigneeId } from './assignedWork';
import { statusLabel } from './labels';
import { taskEditedFields, type TaskEditRecord } from './taskEdits';
import { isTaskClosed, normalizeTaskStatus, type TaskStatusRecord } from './taskWorkflow';
import { deliverablesError, type TaskDeliverable } from './workContext';

const eventLabels = {
  created: 'أُنشئت المهمة',
  assigned: 'أُسندت المهمة',
  reassigned: 'أُعيد إسناد المهمة',
  claimed: 'استلام المهمة',
  unassigned: 'أُلغي إسناد المهمة',
  started: 'بدء التنفيذ',
  resumed: 'استئناف التنفيذ',
  blocked: 'تعطّل التنفيذ',
  submitted: 'تسليم للمراجعة',
  returned: 'إرجاع للتعديل',
  approved: 'اعتماد وإغلاق',
  completed: 'إكمال وإغلاق',
  cancelled: 'إلغاء المهمة',
  reopened: 'إعادة فتح المهمة',
  queued: 'إعادة إلى قائمة العمل',
  corrected: 'تصحيح مهمة مغلقة',
  edited: 'تعديل المهمة',
} as const;

export type TaskTimelineEvent = keyof typeof eventLabels;
export interface TaskOutputRef { id: string; addedAt: string }
export const TASK_HISTORY_REASON_LIMIT = 500;

function workflowEvent(before: EditorialTask | null, after: EditorialTask): TaskTimelineEvent {
  if (!before) return 'created';
  const from = normalizeTaskStatus(before.status);
  const to = normalizeTaskStatus(after.status);
  if (to === 'CANCELLED') return 'cancelled';
  if (isTaskClosed(from) && !isTaskClosed(to)) return 'reopened';
  if (to === 'BLOCKED') return 'blocked';
  if (to === 'IN_REVIEW') return 'submitted';
  if (to === 'COMPLETED') return from === 'IN_REVIEW' ? 'approved' : 'completed';
  if (from === 'IN_REVIEW') return 'returned';
  if (to === 'IN_PROGRESS') return before.execution?.startedAt ? 'resumed' : 'started';
  return 'queued';
}

function outputRefs(items: TaskDeliverable[] | undefined): TaskOutputRef[] {
  return Array.isArray(items) ? items.flatMap((d) => {
    const addedAt = d?.addedAt || d?.uploadedAt;
    return typeof d?.id === 'string' && addedAt ? [{ id: d.id, addedAt }] : [];
  }) : [];
}

/** Enrich only records produced by this accepted write; historical rows keep their original meaning. */
export function stampTaskTimeline(before: EditorialTask | null, after: EditorialTask, actor: {
  id: string; name: string; assigneeName?: string; now: string;
}): EditorialTask {
  // A reason describes this write only. It never survives as a pending command on the record.
  const { historyReason, ...task } = after;
  const reason = typeof historyReason === 'string' ? historyReason.trim() : '';
  let history = task.statusHistory;
  const statusChanged = history !== before?.statusHistory && Array.isArray(history) && history.length > 0;
  const fields = before ? taskEditedFields(before, task) : [];
  const prevAssignee = taskAssigneeId(before ?? undefined);
  const assignee = taskAssigneeId(task);
  const assignment = actor.assigneeName ? { assignedToName: actor.assigneeName } : {};
  const outputs = outputRefs(task.deliverables);
  let sequence = Math.max(before?.statusHistory?.at(-1)?.sequence ?? 0, before?.editHistory?.at(-1)?.sequence ?? 0);
  let outcome = false;
  if (statusChanged && history?.length) {
    const entry = history[history.length - 1];
    const event = workflowEvent(before, task);
    outcome = event === 'submitted' || event === 'approved' || event === 'completed';
    history = [...history.slice(0, -1), {
      ...entry, event, sequence: ++sequence, byName: actor.name,
      ...(!before && assignee ? assignment : {}),
      ...(reason && !entry.reason && event !== 'created' ? { reason } : {}),
      ...(outcome && outputs.length ? { outputs } : {}),
    }];
  }
  let editHistory = Array.isArray(before?.editHistory) ? before.editHistory : undefined;
  if (fields.length) {
    const assignmentChanged = assignee !== prevAssignee;
    const event: TaskTimelineEvent = assignmentChanged ? !assignee ? 'unassigned'
      : prevAssignee ? 'reassigned' : assignee === actor.id ? 'claimed' : 'assigned'
      : isTaskClosed(before?.status) && !statusChanged ? 'corrected' : 'edited';
    const previousOutputs = outputRefs(before?.deliverables);
    const added = fields.includes('deliverables') ? outputs.filter((ref) =>
      !previousOutputs.some((old) => old.id === ref.id && old.addedAt === ref.addedAt)) : [];
    editHistory = [...(editHistory || []).slice(-49), {
      at: statusChanged && history?.length ? history[history.length - 1].at : actor.now,
      byId: actor.id, byName: actor.name, fields, event, sequence: ++sequence,
      ...(assignmentChanged && assignee ? assignment : {}),
      ...(!statusChanged && reason ? { reason } : {}),
      ...(added.length && !outcome ? { outputs: added } : {}),
    }];
  }
  return { ...task, statusHistory: history, editHistory };
}

export function taskTimeline(task: Pick<EditorialTask, 'statusHistory' | 'editHistory'>) {
  const statuses = Array.isArray(task.statusHistory) ? task.statusHistory : [];
  const edits = Array.isArray(task.editHistory) ? task.editHistory : [];
  return [
    ...[...statuses].reverse().map((entry): (TaskStatusRecord & { key: string }) => ({ ...entry, key: 'status-' + entry.at + '-' + entry.status })),
    ...[...edits].reverse().map((entry): (TaskEditRecord & { key: string }) => ({ ...entry, key: 'edit-' + entry.at + '-' + entry.fields.join('-') })),
  ].map((entry, index) => ({ ...entry, key: entry.key + '-' + index, time: Date.parse(entry.at) }))
    .sort((a, b) => (Number.isFinite(b.time) ? b.time : -Infinity) - (Number.isFinite(a.time) ? a.time : -Infinity)
      || (b.sequence ?? 0) - (a.sequence ?? 0));
}

export function taskEventLabel(entry: TaskStatusRecord | TaskEditRecord): string {
  return entry.event && Object.hasOwn(eventLabels, entry.event) ? eventLabels[entry.event]
    : 'status' in entry ? statusLabel(entry.status, 'task') : eventLabels.edited;
}

/** Never resolve old output refs to a different later attachment or retain a removed download path. */
export function resolveTaskOutput(items: TaskDeliverable[] | undefined, ref: TaskOutputRef): TaskDeliverable | undefined {
  const item = items?.find((d) => d.id === ref.id && (d.addedAt || d.uploadedAt) === ref.addedAt);
  return item && !deliverablesError([item]) ? item : undefined;
}
