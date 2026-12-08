import { useId } from 'react';
import type { openEstimateCoverage } from '../../shared/workload';

const count = new Intl.NumberFormat('ar');

/** This is coverage of recorded workload data, never a staff capacity or utilization score. */
export function OpenEstimateCoverage({ totals, receivedAt, receivedAtLabel, periodLabel }: {
  totals: ReturnType<typeof openEstimateCoverage>;
  receivedAt: string;
  receivedAtLabel: string;
  periodLabel: string;
}) {
  const title = useId();
  return <section aria-labelledby={title} className="space-y-2 rounded-xl border border-slate-200 bg-white p-4">
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
      <h2 id={title} className="text-sm font-bold text-slate-900">تغطية تقديرات العمل المفتوح</h2>
      <p className="text-xs text-slate-600">استُلم التقرير: <time dateTime={receivedAt}>{receivedAtLabel}</time></p>
    </div>
    <p className="text-xs text-slate-600">
      تُحصى الأعمال المفتوحة ضمن الفلاتر الحالية. الفترة المختارة ({periodLabel}) تخصّ الإنجاز فقط، لا الحمل المفتوح الآن.
    </p>
    <dl className="grid gap-2 sm:grid-cols-3">
      {[
        ['لها تقدير مسجّل', `${count.format(totals.estimated)} من ${count.format(totals.total)}`],
        ['دون تقدير', count.format(totals.unestimated)],
        ['مجموع الدقائق المقدّرة فقط', totals.minutes === null ? 'غير متاح' : `${count.format(totals.minutes)} دقيقة`],
      ].map(([label, value]) => <div key={label} className="min-w-0 rounded-lg bg-slate-50 p-2.5">
        <dt className="text-xs text-slate-700">{label}</dt>
        <dd className="mt-1 text-sm font-bold tabular-nums text-slate-900">{value}</dd>
      </div>)}
    </dl>
    <p className="text-xs font-medium text-slate-700">
      الطاقة المتاحة غير قابلة للتقدير من هذه البيانات. التقدير ليس وقت عمل فعليًا، وجدول المناوبات لا يثبت التفرّغ.
    </p>
  </section>;
}
