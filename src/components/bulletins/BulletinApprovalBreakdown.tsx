import { approvalStepName, type ApprovalStep, type Bulletin } from '../../shared/bulletins';

export function BulletinApprovalBreakdown({ bulletin, steps, counts, selected, onSelect, locked }: {
  bulletin: Bulletin;
  steps: ApprovalStep[];
  counts: ReadonlyMap<string, number>;
  selected: string | null;
  onSelect: (stepId: string | null) => void;
  locked: number;
}) {
  if (!counts.size) return null;
  return <div role="group" aria-label="القصص حسب خطوة الاعتماد" className="flex flex-wrap items-center gap-1.5 border-t border-slate-200 pt-2 text-xs">
    <span className="font-semibold text-slate-700">بانتظار</span>
    {steps.filter(step => counts.has(step.id)).map(step => (
      <button key={step.id} type="button" aria-pressed={selected === step.id}
        className="min-h-11 rounded-lg border border-slate-200 px-2.5 text-start text-slate-700 hover:bg-slate-100 aria-pressed:border-blue-300 aria-pressed:bg-blue-50 aria-pressed:text-blue-900 sm:min-h-8"
        onClick={() => onSelect(selected === step.id ? null : step.id)}>
        {approvalStepName(step, bulletin)} <span className="ms-1 tabular-nums">{counts.get(step.id)}</span>
      </button>
    ))}
    {locked > 0 && <span className="text-amber-800">قيد التحرير لدى زميل: {locked}</span>}
    {selected && <button type="button" className="min-h-11 px-2 font-medium text-blue-700 underline sm:min-h-8" onClick={() => onSelect(null)}>مسح مرشح الاعتماد</button>}
  </div>;
}
