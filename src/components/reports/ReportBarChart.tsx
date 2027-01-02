import { useId, useState } from 'react';
import { Check, ChevronDown, ListFilter } from 'lucide-react';

export type ReportChartRow = { id: string; label: string; value: number; selectable?: boolean };
const number = new Intl.NumberFormat('ar', { maximumFractionDigits: 2 });

/** Optional chart actions share the same filters as the report form. */
export function ReportBarChart({ title, rows, unit, className = '', selectedId, onSelect }: {
  title: string; rows: readonly ReportChartRow[]; unit?: string; className?: string;
  selectedId?: string;
  onSelect?: (id: string) => void;
}) {
  const heading = useId();
  const [expanded, setExpanded] = useState(false);
  const folded = Math.max(0, rows.length - 6 - (selectedId && rows.some((r,i) => i >= 6 && r.id === selectedId) ? 1 : 0));
  const limit = rows.reduce((max, row) => Math.max(max, Math.abs(row.value)), 0) || 1;
  return <figure aria-labelledby={heading} className={'min-w-0 rounded-lg border border-slate-200 bg-white ' + className}>
    <figcaption id={heading} className="break-words border-b border-slate-200 px-3 py-2 text-sm font-bold text-slate-900">
      {title}{unit && <span className="ms-2 text-xs font-normal text-slate-700">{unit}</span>}
    </figcaption>
    {rows.length ? <dl id={heading+'-rows'} className="divide-y divide-slate-200">
      {rows.map(({ id, label, value, selectable }, index) => {
        const active = selectedId === id && Boolean(id);
        const interactive = !!onSelect && !!id && selectable !== false;
        const Indicator = active ? Check : ListFilter;
        const hide = !expanded && index >= 6 && !active;
        return <div key={id} className={(hide ? 'hidden print:grid ' : 'grid ')+'relative grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-3 py-2 text-start ' +
          (interactive ? 'min-h-11 motion-safe:transition-colors ' + (active ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50') : '')}>
          <dt className="min-w-0 break-words text-xs font-semibold">
            {interactive && onSelect ? <button type="button" aria-pressed={active} onClick={() => onSelect(id)}
              className="flex min-w-0 items-center gap-1.5 text-start after:absolute after:inset-0 after:rounded-sm focus-visible:outline-hidden focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-blue-600">
              <Indicator size={14} aria-hidden className="shrink-0 text-blue-800" />
              <span className="sr-only">تصفية التقرير حسب </span><bdi className="min-w-0 wrap-anywhere">{label}</bdi>
            </button> : <bdi className="min-w-0 wrap-anywhere">{label}</bdi>}
          </dt>
          <dd className="text-end text-xs tabular-nums">{number.format(value)}</dd>
          <dd aria-hidden className="col-span-2 h-1.5 overflow-hidden rounded-sm bg-slate-100">
            <span className={'block h-full origin-left rounded-sm rtl:origin-right motion-safe:transition-transform motion-safe:duration-150 print:[print-color-adjust:exact] ' + (value < 0 ? 'bg-slate-700' : 'bg-blue-600')}
              style={{ transform: 'scaleX(' + Math.abs(value) / limit + ')' }} />
          </dd>
        </div>;
      })}
    </dl> : <p className="px-3 py-3 text-xs text-slate-600">لا توجد نتائج ضمن عوامل التصفية.</p>}
    {folded > 0 && <button type="button" aria-expanded={expanded} aria-controls={heading+'-rows'}
      onClick={() => setExpanded(old => !old)}
      className="no-print flex min-h-11 w-full items-center justify-center gap-1 rounded-b-lg border-t border-slate-200 text-xs font-semibold text-blue-800 hover:bg-slate-50 motion-safe:transition-colors">
      {expanded ? 'عرض أقل' : 'عرض المزيد (' + number.format(folded) + ')'}
      <ChevronDown aria-hidden size={15} className={expanded ? 'rotate-180' : ''} />
    </button>}
  </figure>;
}
