import { nextHrApproval, type HrApproval, type HrApprovalSteps } from '../../shared/hrLeavePolicy';

/** Preview exactly the supported approval path; no record, notification or balance change. */
export function hrApprovalStages(mode: HrApproval) {
  if (!['MANAGER', 'HR', 'BOTH'].includes(mode)) return null;
  const steps: HrApprovalSteps = {};
  const stages: ('MANAGER' | 'HR')[] = [];
  let stage = nextHrApproval(mode, steps);
  while (stage && stages.length < 2) {
    stages.push(stage);
    steps[stage === 'MANAGER' ? 'manager' : 'hr'] = 'preview';
    stage = nextHrApproval(mode, steps);
  }
  return stage ? null : stages;
}
