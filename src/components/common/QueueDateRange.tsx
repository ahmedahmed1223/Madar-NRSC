import { useId } from 'react';
import { ArabicDateInput } from './ArabicDateInput';

export function QueueDateRange({ from, to, onFrom, onTo, label }: {
  from: string; to: string; onFrom: (date: string) => void; onTo: (date: string) => void; label?: string;
}) {
  const hint = useId();
  const invalid = !!from && !!to && from > to;
  const field = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-2 text-base text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-500';
  return (
    <fieldset className="@container/range min-w-0 w-full">
      <legend className={label ? 'pb-1 text-xs font-semibold text-slate-700' : 'sr-only'}>{label || 'الفترة المخصصة'}</legend>
      {invalid && <p id={hint} role="alert" className="pb-1 text-xs text-rose-800">اجعل تاريخ النهاية في يوم البداية أو بعده.</p>}
      <div className="grid grid-cols-1 gap-2 @[19rem]/range:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-xs font-semibold">
          من تاريخ
          <ArabicDateInput aria-label="من تاريخ" className={field} value={from} max={to || undefined} onChange={event => onFrom(event.target.value)}
            aria-invalid={invalid} aria-describedby={invalid ? hint : undefined} />
        </label>
        <label className="grid min-w-0 gap-1 text-xs font-semibold">
          إلى تاريخ
          <ArabicDateInput aria-label="إلى تاريخ" className={field} value={to} min={from || undefined} onChange={event => onTo(event.target.value)}
            aria-invalid={invalid} aria-describedby={invalid ? hint : undefined} />
        </label>
      </div>
    </fieldset>
  );
}
