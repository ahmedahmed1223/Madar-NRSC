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

const eventSchema = z.strictObject({
  kind: eventKind,
  occurredAt: z.string().max(35).refine(value => Number.isFinite(workReminderInstant(value))),
});

type TaskSnapshot = Pick<EditorialTask, 'status' | 'dueDate' | 'departmentId' | 'assigneeId' | 'assignedToId'>;

type TaskAutomationEffect =
  | { kind: 'assignee_reminder'; assigneeId: string }
  | { kind: 'department_escalation'; departmentId: string };

type BlockReason = 'forbidden' | 'invalid_rule' | 'invalid_event' | 'event_mismatch' | 'task_closed'
  | 'task_not_blocked' | 'deadline_unavailable' | 'deadline_not_reached' | 'assignee_missing' | 'department_missing';

export type TaskAutomationPreview = { status: 'matched'; effects: TaskAutomationEffect[] }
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
  const rule = taskAutomationRuleSchema.safeParse(rawRule);
  if (!rule.success) return block('invalid_rule');
  const event = eventSchema.safeParse(rawEvent);
  if (!event.success) return block('invalid_event');
  if (rule.data.event !== event.data.kind) return block('event_mismatch');
  if (isTaskClosed(task.status)) return block('task_closed');

  const status = normalizeTaskStatus(task.status);
  let overdueMinutes = 0;
  if (event.data.kind === 'task.blocked') {
    if (status !== 'BLOCKED') return block('task_not_blocked');
  } else {
    const deadline = workReminderInstant(task.dueDate);
    if (!Number.isFinite(deadline)) return block('deadline_unavailable');
    const overdueMilliseconds = workReminderInstant(event.data.occurredAt) - deadline;
    if (overdueMilliseconds < 0) return block('deadline_not_reached');
    overdueMinutes = Math.floor(overdueMilliseconds / 60_000);
  }
  for (const [conditionIndex, condition] of rule.data.conditions.entries()) {
    const matches = condition.kind === 'status_is' ? status === condition.value : overdueMinutes >= condition.value;
    if (!matches) return { status: 'blocked', reason: 'condition_not_met', conditionIndex, effects: [] };
  }

  const effects: TaskAutomationEffect[] = [];
  for (const action of rule.data.actions) {
    if (action === 'assignee_reminder') {
      const assigneeId = taskAssigneeId(task);
      if (!assigneeId) return block('assignee_missing');
      effects.push({ kind: action, assigneeId });
    } else {
      const departmentId = task.departmentId?.trim();
      if (!departmentId) return block('department_missing');
      effects.push({ kind: action, departmentId });
    }
  }
  return { status: 'matched', effects };
}
