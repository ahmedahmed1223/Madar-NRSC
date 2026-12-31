import type { TaskWorkflowRules } from '../../shared/taskWorkflow';

/** Draft only. Preserve permissions, escalation, and all unrelated settings. */
export function taskWorkflowPreset(preset: 'direct' | 'review'): TaskWorkflowRules {
  return preset === 'review' ? { requireReview: true, requireChecklistComplete: true, requireDeliverableOrNote: true }
    : { requireReview: false };
}
