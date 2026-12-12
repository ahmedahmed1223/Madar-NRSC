import { z } from 'zod';
import type { EditorialTask } from '../types';
import { taskAssigneeId } from './assignedWork';
import { isTaskClosed, normalizeTaskStatus } from './taskWorkflow';
import { workReminderInstant } from './workReminders';

const eventKind = z.enum(['task.deadline_passed', 'task.blocked']);
const actionKind = z.enum(['assignee_reminder', 'department_escalation']);
const conditionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('status_is'), value: z.enum(['TODO', 'IN_PROGRESS', 'IN_REVIEW', 'BLOCKED']) }),
  z.strictObject({ kind: z.literal('overdue_minutes_at_least'), value: z.number().int().min(1).max(43_200) }),
]);

export const taskAutomationRuleSchema = z.strictObject({
  event: eventKind,
  conditions: z.array(conditionSchema).max(8),
  actions: z.array(actionKind).min(1).max(2),
}).refine(rule => new Set(rule.actions).size === rule.actions.length, { path: ['actions'] })
  .refine(rule => rule.event === 'task.deadline_passed'
    || rule.conditions.every(condition => condition.kind !== 'overdue_minutes_at_least'), { path: ['conditions'] });

// Distinct schemas keep rehearsal-only actions and branches out of approved runtime policy.
const previewEvent = z.enum([...eventKind.options, 'task.in_review']);
const previewActions = z.array(z.enum([...actionKind.options, 'request_approval'])).min(1).max(3)
  .refine(actions => new Set(actions).size === actions.length);
export const taskAutomationDraftRuleSchema = z.strictObject({
  event: previewEvent,
  conditions: z.array(conditionSchema).max(8),
  actions: previewActions,
  otherwiseActions: previewActions.optional(),
}).refine(rule => !rule.otherwiseActions || rule.conditions.length > 0, { path: ['otherwiseActions'] })
  .refine(rule => rule.event === 'task.deadline_passed'
    || rule.conditions.every(condition => condition.kind !== 'overdue_minutes_at_least'), { path: ['conditions'] });

// This narrower shape may be approved for one overdue task. Never publish it as a recurring rule.
const notificationSteps = z.array(actionKind).min(1).max(2).refine(steps => new Set(steps).size === steps.length);
export const reviewedNoticeRuleSchema = z.strictObject({
  event: z.literal('task.deadline_passed'),
  conditions: z.array(conditionSchema).min(1).max(8),
  actions: notificationSteps,
  otherwiseActions: notificationSteps,
});

const eventSchema = z.strictObject({
  kind: previewEvent,
  occurredAt: z.string().max(35).refine(value => Number.isFinite(workReminderInstant(value))),
});

type TaskSnapshot = Pick<EditorialTask, 'status' | 'dueDate' | 'departmentId' | 'assigneeId' | 'assignedToId'>;

type TaskAutomationEffect =
  | { kind: 'request_approval' }
  | { kind: 'assignee_reminder'; assigneeId: string }
  | { kind: 'department_escalation'; departmentId: string };

type BlockReason = 'forbidden' | 'invalid_rule' | 'invalid_event' | 'event_mismatch' | 'task_closed'
  | 'task_not_in_review' | 'task_not_blocked' | 'deadline_unavailable' | 'deadline_not_reached' | 'assignee_missing' | 'department_missing';

export type RehearsalDecision = 'advance' | 'approve' | 'reject' | 'restart';
export type RehearsalProgress = {
  cursor: string; step: number; status: 'ready' | 'awaiting_approval' | 'rejected' | 'completed';
};

export type TaskAutomationPreview = { status: 'matched'; branch?: 'then' | 'otherwise'; failedConditionIndex?: number; effects: TaskAutomationEffect[] }
  | { status: 'blocked'; reason: BlockReason; effects: [] }
  | { status: 'blocked'; reason: 'condition_not_met'; conditionIndex: number; effects: [] };

/** Pure preview only. The server adapter must supply trusted permission decisions and a scoped task snapshot,
 * never permission flags from a request or an event payload. Nothing in a preview is an execution grant. */
export function simulateTaskAutomation(
  rawRule: unknown, rawEvent: unknown, task: TaskSnapshot,
  access: { canSimulateRules: boolean; canReadTask: boolean },
): TaskAutomationPreview {
  const block = (reason: BlockReason): TaskAutomationPreview => ({ status: 'blocked', reason, effects: [] });
  if (access.canSimulateRules !== true || access.canReadTask !== true) return block('forbidden');
  const rule = taskAutomationDraftRuleSchema.safeParse(rawRule);
  if (!rule.success) return block('invalid_rule');
  const event = eventSchema.safeParse(rawEvent);
  if (!event.success) return block('invalid_event');
  if (rule.data.event !== event.data.kind) return block('event_mismatch');
  if (isTaskClosed(task.status)) return block('task_closed');

  const status = normalizeTaskStatus(task.status);
  let overdueMinutes = 0;
  if (event.data.kind === 'task.blocked') {
    if (status !== 'BLOCKED') return block('task_not_blocked');
  } else if (event.data.kind === 'task.in_review') {
    if (status !== 'IN_REVIEW') return block('task_not_in_review');
  } else {
    const deadline = workReminderInstant(task.dueDate);
    if (!Number.isFinite(deadline)) return block('deadline_unavailable');
    const overdueMilliseconds = workReminderInstant(event.data.occurredAt) - deadline;
    if (overdueMilliseconds < 0) return block('deadline_not_reached');
    overdueMinutes = Math.floor(overdueMilliseconds / 60_000);
  }
  let failedConditionIndex: number | undefined;
  for (const [conditionIndex, condition] of rule.data.conditions.entries()) {
    const matches = condition.kind === 'status_is' ? status === condition.value : overdueMinutes >= condition.value;
    if (!matches) {
      if (!rule.data.otherwiseActions) return { status: 'blocked', reason: 'condition_not_met', conditionIndex, effects: [] };
      failedConditionIndex = conditionIndex;
      break;
    }
  }

  const effects: TaskAutomationEffect[] = [];
  const actions = failedConditionIndex === undefined ? rule.data.actions : rule.data.otherwiseActions!;
  for (const action of actions) {
    if (action === 'request_approval') {
      effects.push({ kind: action });
    } else if (action === 'assignee_reminder') {
      const assigneeId = taskAssigneeId(task);
      if (!assigneeId) return block('assignee_missing');
      effects.push({ kind: action, assigneeId });
    } else {
      const departmentId = task.departmentId?.trim();
      if (!departmentId) return block('department_missing');
      effects.push({ kind: action, departmentId });
    }
  }
  if (!rule.data.otherwiseActions) return { status: 'matched', effects };
  return failedConditionIndex === undefined
    ? { status: 'matched', branch: 'then', effects }
    : { status: 'matched', branch: 'otherwise', failedConditionIndex, effects };
}
