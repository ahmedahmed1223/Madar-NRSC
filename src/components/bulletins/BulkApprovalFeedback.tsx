import { useEffect, useRef } from 'react';
import { X } from 'lucide-react';
import type { useRundownApproval } from './useRundownApproval';

export function SelectApprovalRows({ selected, total, disabled, onChange }: {
  selected: number; total: number; disabled: boolean; onChange: (checked: boolean) => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { if (input.current) input.current.indeterminate = selected > 0 && selected < total; }, [selected, total]);
  return <label className="inline-flex min-h-8 min-w-8 cursor-pointer items-center justify-center">
    <input ref={input} type="checkbox" aria-label="تحديد القصص المتاحة الظاهرة"
      disabled={disabled || !total} checked={total > 0 && selected === total} onChange={event => onChange(event.target.checked)} />
  </label>;
}

export function BulkApprovalFeedback({ result, busy, clearResult }: Pick<ReturnType<typeof useRundownApproval>, 'result' | 'busy' | 'clearResult'>) {
  if (!result && !busy) return null;
  return <section aria-label="نتيجة الاعتماد الجماعي" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3 text-sm">
    {busy && <p role="status">جارٍ مراجعة الاعتماد الجماعي وتأكيده…</p>}
    {!busy && result && <>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="font-semibold">
          {result.approved} معتمدة للهواء · {result.next} بانتظار خطوة تالية · {result.failures.length} لم يُؤكّد اعتمادها
        </p>
        <button type="button" className="min-h-9 min-w-9 rounded-md hover:bg-slate-100" aria-label="إغلاق نتيجة الاعتماد" onClick={clearResult}>
          <X className="mx-auto h-4 w-4" aria-hidden />
        </button>
      </div>
      {result.failures.length > 0 && <ul className="max-h-52 space-y-1 overflow-auto text-slate-700">
        {result.failures.map(item => <li className="break-words" key={item.id}><strong>{item.title}</strong> · {item.reason}</li>)}
      </ul>}
    </>}
  </section>;
}
