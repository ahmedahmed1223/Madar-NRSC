import { useId } from 'react';
import { Check, ListFilter } from 'lucide-react';

export type ReportChartRow = { id: string; label: string; value: number; selectable?: boolean };
const number = new Intl.NumberFormat('ar', { maximumFractionDigits: 2 });

/** Optional chart actions share the same filters as the report form. */
export function ReportBarChart({ title, rows, unit, className = '', selectedId, onSelect }: {
  title: string; rows: readonly ReportChartRow[]; unit?: string; className?: string;
  selectedId?: string;
  onSelect?: (id: string) => void;
}) {
  const heading = useId();
  const limit = rows.reduce((max, row) => Math.max(max, Math.abs(row.value)), 0) || 1;
  return <figure aria-labelledby={heading} className={'min-w-0 rounded-lg border border-slate-200 bg-white ' + className}>
    <figcaption id={heading} className="break-words border-b border-slate-200 px-3 py-2 text-sm font-bold text-slate-900">
      {title}{unit && <span className="ms-2 text-xs font-normal text-slate-700">{unit}</span>}
    </figcaption>
    {rows.length ? <ul className="divide-y divide-slate-200">
      {rows.map(({ id, label, value, selectable }) => {
        const active = selectedId === id && Boolean(id);
        const interactive = !!onSelect && !!id && selectable !== false;
        const Indicator = active ? Check : ListFilter;
        const content = <>
          <span className="flex min-w-0 items-center gap-1.5 break-words text-xs font-semibold">
            {interactive && <><Indicator size={14} aria-hidden="true" className="shrink-0 text-blue-800" />
              <span className="sr-only">تصفية التقرير حسب </span></>}
            <bdi className="min-w-0 wrap-anywhere">{label}</bdi>
          </span>
          <span className="text-end font-mono text-xs tabular-nums">{number.format(value)}</span>
          <span aria-hidden="true" className="col-span-2 block h-1.5 overflow-hidden rounded-sm bg-slate-100">
            <span className={'block h-full origin-left rounded-sm rtl:origin-right motion-safe:transition-transform motion-safe:duration-150 print:[print-color-adjust:exact] ' + (value < 0 ? 'bg-slate-700' : 'bg-blue-600')}
              style={{ transform: 'scaleX(' + Math.abs(value) / limit + ')' }} />
          </span>
        </>;
        const rowClass = 'grid w-full grid-cols-[minmax(0,1fr)_auto] items-center gap-x-3 gap-y-1.5 px-3 py-2 text-start';
        return <li key={id}>{interactive && onSelect
          ? <button type="button" aria-pressed={active} onClick={() => onSelect(id)}
            className={rowClass + ' min-h-11 focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-blue-600 motion-safe:transition-colors motion-safe:duration-150 ' +
              (active ? 'bg-blue-50 text-blue-950' : 'hover:bg-slate-50')}>
            {content}
          </button>
          : <div className={rowClass}>{content}</div>}
        </li>;
      })}
    </ul> : <p className="px-3 py-3 text-xs text-slate-600">لا توجد نتائج ضمن عوامل التصفية.</p>}
  </figure>;
}
