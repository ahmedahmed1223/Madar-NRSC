import { describe, expect, it } from 'vitest';
import { nextHrApproval, type HrApproval } from '../../src/shared/hrLeavePolicy';
import { hrApprovalStages } from '../../src/components/workflow/hrApprovalStages';

describe('workflow designer HR preview', () => {
  it.each([
    ['MANAGER', ['MANAGER']], ['HR', ['HR']], ['BOTH', ['MANAGER', 'HR']],
  ] as const)('shows exactly the canonical approval order for %s', (approval, expected) => {
    const steps: { manager?: string; hr?: string } = {};
    const actual: string[] = [];
    let next: ReturnType<typeof nextHrApproval>;
    while ((next = nextHrApproval(approval, steps))) {
      actual.push(next);
      steps[next === 'MANAGER' ? 'manager' : 'hr'] = 'synthetic-approval';
    }
    expect(hrApprovalStages(approval)).toEqual(expected);
    expect(hrApprovalStages(approval)).toEqual(actual);
  });
  it('rejects unrecognized approval modes rather than showing automatic approval', () => {
    expect(hrApprovalStages('unknown' as HrApproval)).toBeNull();
  });
});

import { taskWorkflowOptions, taskWorkflowError } from '../../src/shared/taskWorkflow';
import { taskWorkflowPreset } from '../../src/components/workflow/taskWorkflowPreset';

it('presets match supported task rules and never change self-claim rights or escalation', () => {
  const current = { allowSelfClaim: false, allowAssigneeCreateOwn: true, escalationMinutes: 60 };
  const normal = taskWorkflowPreset('direct');
  const review = taskWorkflowPreset('review');
  expect(taskWorkflowError(normal)).toBeNull();
  expect(taskWorkflowError(review)).toBeNull();
  expect(taskWorkflowOptions('IN_PROGRESS', { ...current, ...normal }, false)).toContain('COMPLETED');
  expect(taskWorkflowOptions('IN_PROGRESS', { ...current, ...review }, true)).not.toContain('COMPLETED');
  expect(taskWorkflowOptions('IN_REVIEW', review, false)).not.toContain('COMPLETED');
  expect(taskWorkflowOptions('IN_REVIEW', review, true)).toContain('COMPLETED');
  for (const preset of [normal, review]) {
    expect(preset).not.toHaveProperty('allowSelfClaim');
    expect(preset).not.toHaveProperty('allowAssigneeCreateOwn');
    expect(preset).not.toHaveProperty('escalationMinutes');
  }
});
