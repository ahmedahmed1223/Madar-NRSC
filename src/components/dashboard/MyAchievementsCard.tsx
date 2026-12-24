import { useEffect, useState } from 'react';
import { ChartColumn, NotebookPen, Plus, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../services/http';
import type { PersonalWorkLog } from '../../shared/personalWorkLog';

type Totals = PersonalWorkLog['totals'];
const numbers = new Intl.NumberFormat('ar');

export function MyAchievementsCard({ today, title, onNavigate }: {
  today: string; title: string; onNavigate: (path: string) => void;
}) {
  const [totals, setTotals] = useState<Totals | null>();
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    const query = new URLSearchParams({ from: today, to: today, totalsOnly: '1' });
    const refresh = () => setAttempt(value => value + 1);
    window.addEventListener('online', refresh);
    setTotals(undefined);
    void apiFetch<{ totals: Totals }>('/api/v1/work-log/mine?' + query, { signal: controller.signal, cache: 'no-store' })
      .then(result => { if (!controller.signal.aborted) setTotals(result?.totals ?? null); })
      .catch(() => { if (!controller.signal.aborted) setTotals(null); });
    return () => {
      controller.abort();
      window.removeEventListener('online', refresh);
    };
  }, [today, attempt]);

  return <section data-testid="my-achievements" aria-labelledby="my-achievements-title" className="midone-panel midone-dashboard-work-card min-w-0 border-t border-slate-200 bg-white">
    <header className="flex min-h-12 flex-wrap items-center justify-between gap-1 border-b border-slate-200 px-4">
      <h3 id="my-achievements-title" className="inline-flex items-center gap-1.5 text-sm font-bold text-slate-800">
        <NotebookPen aria-hidden className="size-4 text-blue-700" />{title}
        {totals && <span className="text-xs font-normal tabular-nums text-slate-600"><span className="sr-only">إجمالي السجلات </span>{numbers.format(totals.total)}</span>}
      </h3>
      <button type="button" onClick={() => onNavigate('/work-log')} className="inline-flex min-h-11 items-center gap-1 text-xs font-bold text-blue-700 hover:underline">
        <Plus size={15} aria-hidden />إضافة إنجاز
      </button>
    </header>
    <div role="status" className="px-4 py-3 text-xs text-slate-600">
      {totals === undefined ? 'جارٍ تحميل الإنجازات…' : totals === null ? 'تعذّر تحديث ملخّص سجل العمل.' :
        totals.total === 0 ? 'لم تُسجّل إنجازات اليوم بعد.' :
          <dl className="grid grid-cols-3 gap-2">
            {([['محتسب', totals.counted], ['بانتظار الاعتماد', totals.pending], ['معاد للتعديل', totals.returned]] as const)
              .map(([label, count]) => <div key={label} className="flex min-w-0 flex-col-reverse justify-end gap-1">
                <dt>{label}</dt>
                <dd className="text-xl font-bold tabular-nums text-slate-900">{numbers.format(count)}</dd>
              </div>)}
          </dl>}
    </div>
    <footer className="flex flex-wrap items-center justify-between px-4">
      <button type="button" onClick={() => onNavigate('/work-log/report-today')} className="inline-flex min-h-11 items-center gap-1.5 text-xs font-bold text-blue-700 hover:underline">
        <ChartColumn size={16} aria-hidden />تقرير إنجازي
      </button>
      <button type="button" aria-label="تحديث إنجازاتي اليوم" disabled={totals === undefined} onClick={() => setAttempt(value => value + 1)}
        className="inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-md text-xs text-slate-600 hover:bg-slate-50 disabled:opacity-50">
        <RefreshCw size={15} aria-hidden />{totals === null && 'إعادة المحاولة'}
      </button>
    </footer>
  </section>;
}
