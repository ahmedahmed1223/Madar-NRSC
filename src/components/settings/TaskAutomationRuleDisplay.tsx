import type { z } from 'zod';
import type { taskAutomationRuleSchema } from '../../shared/automationSimulation';

type Rule = z.infer<typeof taskAutomationRuleSchema>;

const actionLabel: Record<Rule['actions'][number], string> = {
  assignee_reminder: 'تذكير المكلّف',
  department_escalation: 'رفع تنبيه إلى القسم',
};
const eventLabel: Record<Rule['event'], string> = {
  'task.deadline_passed': 'تجاوز موعد المهمة',
  'task.blocked': 'تعطّل المهمة',
};
const statusLabel = { TODO: 'جديدة', IN_PROGRESS: 'قيد التنفيذ', IN_REVIEW: 'قيد المراجعة', BLOCKED: 'متعثّرة' };

export function taskAutomationEventLabel(event: Rule['event']) {
  return eventLabel[event];
}

export function TaskAutomationRuleDisplay({ rule }: { rule: Rule }) {
  return <dl className="grid min-w-0 gap-2 text-sm">
    <div><dt className="font-bold">الحدث</dt><dd>{eventLabel[rule.event]}</dd></div>
    <div><dt className="font-bold">الشروط</dt><dd>{rule.conditions.length ? <ol className="list-decimal ps-5">
      {rule.conditions.map((condition, index) => <li key={index}>{condition.kind === 'status_is'
        ? 'حالة المهمة: ' + statusLabel[condition.value] : 'تجاوز الموعد بالدقائق (على الأقل): ' + condition.value}</li>)}
    </ol> : 'بلا شروط إضافية'}</dd></div>
    <div><dt className="font-bold">الإجراءات المقترحة</dt><dd>{rule.actions.map(action => actionLabel[action]).join('، ')}</dd></div>
  </dl>;
}
