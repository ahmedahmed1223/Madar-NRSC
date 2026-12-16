import type { StepExecutionRules } from './cardExecution';

export type TrialEvent = { stepId: string; action: 'نجاح' | 'تسليم جزئي' | 'رفض' | 'إعادة للعمل' };

/** Replay only the local draft. A return invalidates results that depended on that step. */
export function workflowTrial(steps: ({ id: string } & StepExecutionRules)[], events: TrialEvent[]) {
  const edges = new Map(steps.map((step, index) => [step.id, step.dependencies ?? steps.slice(0, index)
    .map(previous => ({ stepId: previous.id, threshold: 'DONE' as const }))]));
  const outcomes = new Map<string, TrialEvent['action']>();
  const ready = (id: string) => edges.get(id)?.every(edge => outcomes.get(edge.stepId) === 'نجاح' ||
    edge.threshold === 'PARTIAL' && outcomes.get(edge.stepId) === 'تسليم جزئي') ?? false;
  for (const event of events) {
    if (!ready(event.stepId)) continue;
    outcomes.set(event.stepId, event.action);
    if (event.action !== 'نجاح') {
      let changed = true;
      while (changed) {
        changed = false;
        for (const id of outcomes.keys()) if (!ready(id)) {
          outcomes.delete(id);
          changed = true;
        }
      }
    }
  }
  return { ready, outcomes };
}
