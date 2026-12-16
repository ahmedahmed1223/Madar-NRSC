import type { TaskAutomationPreview } from './automationSimulation';

export type RulePreview = {
  draftId: string;
  taskVersion: number;
  event: 'task.deadline_passed' | 'task.in_review' | 'task.blocked';
  result: TaskAutomationPreview;
};

/** A row denotes an affected rule, not a pair of rules. Twenty identical rules yield twenty rows. */
export function taskRuleOverlaps(previews: RulePreview[]) {
  if (previews.some(row => row.taskVersion !== previews[0].taskVersion)) throw new Error('تغيّرت المهمة أثناء المقارنة. أعد المحاكاة.');
  const rows = previews.flatMap(({ draftId, event, result }, index) => {
    if (result.status !== 'matched') return [];
    return result.effects.map(effect => {
      const target = 'assigneeId' in effect ? effect.assigneeId : 'departmentId' in effect ? effect.departmentId : '';
      return { draftId, event, number: index + 1, branch: result.branch, kind: effect.kind, target,
        key: JSON.stringify([event, effect.kind, target]) };
    });
  });
  return rows.flatMap(row => {
    const others = rows.filter(other => other.key === row.key && other.draftId !== row.draftId).map(other => other.number);
    return others.length ? [{ ...row, others }] : [];
  });
}
