import { useId } from 'react';

export type ReportChartRow = { id: string; label: string; value: number };
const number = new Intl.NumberFormat('ar', { maximumFractionDigits: 2 });

/** Numeric labels are the accessible data. The bars repeat the same values visually. */
export function ReportBarChart({ title, rows, unit, className = '' }: {
  title: string; rows: readonly ReportChartRow[]; unit?: string; className?: string;
}) {
  const heading = useId();
  const limit = rows.reduce((max, row) => Math.max(max, Math.abs(row.value)), 0) || 1;
  return <figure aria-labelledby={heading} className={'min-w-0 rounded-lg border border-slate-200 bg-white ' + className}>
    <figcaption id={heading} className="break-words border-b border-slate-200 px-3 py-2 text-sm font-bold text-slate-900">
      {title}{unit && <span className="ms-2 text-xs font-normal text-slate-700">{unit}</span>}
    </figcaption>
    {rows.length ? <dl className="divide-y divide-slate-200 px-3">
      {rows.map(({ id, label, value }) => <div key={id} className="grid grid-cols-[minmax(0,1fr)_minmax(4rem,1fr)] items-center gap-3 py-2">
        <dt className="min-w-0 break-words text-xs font-semibold"><bdi>{label}</bdi></dt>
        <dd className="min-w-0">
          <span className="block text-end font-mono text-xs tabular-nums">{number.format(value)}</span>
          <span aria-hidden="true" className="mt-1 block h-2 rounded-sm bg-slate-100">
            <span className={'block h-full rounded-sm print:[print-color-adjust:exact] ' + (value < 0 ? 'bg-slate-700' : 'bg-blue-600')}
              style={{ width: (100 * Math.abs(value) / limit) + '%' }} />
          </span>
        </dd>
      </div>)}
    </dl> : <p className="px-3 py-3 text-xs text-slate-600">لا توجد نتائج ضمن عوامل التصفية.</p>}
  </figure>;
}
