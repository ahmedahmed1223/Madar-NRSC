import { describe, expect, it } from 'vitest';
import { simulateTaskAutomation } from '../../src/shared/automationSimulation';

const rule = {
  event: 'task.deadline_passed',
  conditions: [{ kind: 'status_is', value: 'IN_PROGRESS' }, { kind: 'overdue_minutes_at_least', value: 30 }],
  actions: ['department_escalation', 'assignee_reminder'],
};
const event = { kind: 'task.deadline_passed', occurredAt: '2026-12-08T00:00:00+02:00' };
const task = {
  status: 'IN_PROGRESS' as const,
  dueDate: '2026-12-07T21:30:00Z',
  assigneeId: 'editor-1',
  departmentId: 'news-1',
};
const access = { canSimulateRules: true, canReadTask: true };

describe('task automation dry-run', () => {
  it('returns the ordered effect preview without mutating inputs', () => {
    const rulesBefore = structuredClone(rule);
    const eventBefore = structuredClone(event);
    const taskBefore = structuredClone(task);
    expect(simulateTaskAutomation(rule, event, task, access)).toEqual({
      status: 'matched',
      effects: [
        { kind: 'department_escalation', departmentId: 'news-1' },
        { kind: 'assignee_reminder', assigneeId: 'editor-1' },
      ],
    });
    expect([rule, event, task]).toEqual([rulesBefore, eventBefore, taskBefore]);
  });

  it('explains the first failed condition in the configured order', () => {
    const noMatchTask = { ...task, status: 'BLOCKED' as const, dueDate: '2026-12-07T21:50:00Z' };
    expect(simulateTaskAutomation(rule, event, noMatchTask, access)).toEqual({
      status: 'blocked', reason: 'condition_not_met', conditionIndex: 0, effects: [],
    });
    const statusMatches = { ...noMatchTask, status: 'IN_PROGRESS' as const };
    expect(simulateTaskAutomation(rule, event, statusMatches, access)).toEqual({
      status: 'blocked', reason: 'condition_not_met', conditionIndex: 1, effects: [],
    });
    expect(simulateTaskAutomation({ ...rule, conditions: [...rule.conditions].reverse() }, event, statusMatches, access)).toEqual({
      status: 'blocked', reason: 'condition_not_met', conditionIndex: 0, effects: [],
    });
  });

  it.each([{ canSimulateRules: false, canReadTask: true }, { canSimulateRules: true, canReadTask: false }])(
    'does not disclose a reason dependent on hidden task or rule data without authorization',
    denied => expect(simulateTaskAutomation({}, {}, task, denied)).toEqual({ status: 'blocked', reason: 'forbidden', effects: [] }),
  );

  it.each([
    { ...rule, actions: ['publish_bulletin'] },
    { ...rule, actions: ['assignee_reminder', 'assignee_reminder'] },
    { ...rule, conditions: [{ kind: 'sql', value: 'expression' }] },
    { ...rule, conditions: Array.from({ length: 9 }, () => rule.conditions[0]) },
    { ...rule, event: 'unknown_event' },
    { ...rule, event: 'task.blocked' },
    { ...rule, notes: 'unknown field' },
  ])('rejects unsupported or unbounded rules instead of interpreting them', invalid => {
    expect(simulateTaskAutomation(invalid, event, task, access)).toEqual({
      status: 'blocked', reason: 'invalid_rule', effects: [],
    });
  });

  it.each([
    [{ ...event, occurredAt: '2026-12-08T00:00:00' }, task, 'invalid_event'],
    [{ ...event, kind: 'task.blocked' }, task, 'event_mismatch'],
    [event, { ...task, status: 'COMPLETED' as const }, 'task_closed'],
    [event, { ...task, dueDate: undefined }, 'deadline_unavailable'],
    [event, { ...task, dueDate: '2026-12-07T22:00:01Z' }, 'deadline_not_reached'],
    [event, { ...task, assigneeId: undefined }, 'assignee_missing'],
    [event, { ...task, departmentId: undefined }, 'department_missing'],
  ] as const)('returns no partial effects on a blocked preview (%#)', (input, snapshot, reason) => {
    expect(simulateTaskAutomation(rule, input, snapshot, access)).toEqual({ status: 'blocked', reason, effects: [] });
  });

  it('uses the actual task state for a blocked event without a deadline', () => {
    const blocked = { ...event, kind: 'task.blocked' };
    const blockedRule = { ...rule, event: 'task.blocked', conditions: [{ kind: 'status_is', value: 'BLOCKED' }] };
    expect(simulateTaskAutomation(blockedRule, blocked, { ...task, dueDate: undefined }, access)).toMatchObject({
      status: 'blocked', reason: 'task_not_blocked',
    });
    expect(simulateTaskAutomation(blockedRule, blocked, { ...task, dueDate: undefined, status: 'BLOCKED' }, access)).toMatchObject({
      status: 'matched',
    });
  });
});
