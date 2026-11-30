import { useEffect, useState } from 'react';
import { addDaysIso, arabicDate, localDateString } from '../../shared/dates';
import { apiFetch } from '../../services/http';
import type { PersonalWorkLog, PersonalWorkLogItem } from '../../shared/personalWorkLog';

type Period = 'today' | 'week' | 'month' | 'custom';
type Filters = { period: Period; from: string; to: string; source: string };
const initialFilters: Filters = { period: 'week', from: '', to: '', source: '' };
const control = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const card = 'grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
const sources: Record<PersonalWorkLogItem['kind'], string> = {
  manual: 'إدخال يدوي', task: 'مهمة مكتملة', productionCard: 'تكليف منجز',
  cgBulletin: 'إعداد موجز', cgDaily: 'متابعة العواجل والشريط',
};
const statuses: Record<PersonalWorkLogItem['status'], string> = {
  recorded: 'مسجّل', pending: 'بانتظار الاعتماد', approved: 'معتمد', returned: 'معاد للتعديل',
};

function reportParams(filters: Filters) {
  const today = localDateString();
  const weekStart = addDaysIso(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 1) % 7));
  const from = { today, week: weekStart, month: today.slice(0, 8) + '01', custom: filters.from }[filters.period];
  const to = filters.period === 'custom' ? filters.to : today;
  const params = new URLSearchParams();
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (filters.source) params.set('source', filters.source);
  return params.toString();
}

export function PersonalWorkLogReport() {
  const [filters, setFilters] = useState(initialFilters);
  const [applied, setApplied] = useState(() => ({ query: reportParams(initialFilters) }));
  const [report, setReport] = useState<PersonalWorkLog | null>(null);
  const [error, setError] = useState('');
  const [limit, setLimit] = useState(25);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<PersonalWorkLog>('/api/v1/work-log/mine?' + applied.query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setReport(result); })
      .catch(err => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'تعذّر تحميل التقرير.'); });
    return () => controller.abort();
  }, [applied]);

  const load = () => {
    setLimit(25);
    setReport(null);
    setError('');
    setApplied({ query: reportParams(filters) });
  };
  return <div className="grid min-w-0 gap-4">
    <form className={card} onSubmit={event => { event.preventDefault(); load(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid gap-1 font-semibold">الفترة
          <select className={control} value={filters.period} onChange={event => setFilters({ ...filters, period: event.target.value as Period })}>
            <option value="today">اليوم</option><option value="week">هذا الأسبوع</option><option value="month">هذا الشهر</option>
            <option value="custom">فترة مخصصة</option>
          </select>
        </label>
        <label className="grid gap-1 font-semibold">مصدر الإنجاز
          <select className={control} value={filters.source} onChange={event => setFilters({ ...filters, source: event.target.value })}>
            <option value="">كل الأعمال</option><option value="assignments">المهام والتكليفات</option>
            <option value="cg">الموجز والعواجل والشريط</option><option value="manual">إدخال يدوي</option>
          </select>
        </label>
        {filters.period === 'custom' && <>
          <label className="grid gap-1 font-semibold">من تاريخ<input type="date" className={control} value={filters.from} max={filters.to || undefined} required
            onChange={event => setFilters({ ...filters, from: event.target.value })} /></label>
          <label className="grid gap-1 font-semibold">إلى تاريخ<input type="date" className={control} value={filters.to} min={filters.from || undefined} required
            onChange={event => setFilters({ ...filters, to: event.target.value })} /></label>
        </>}
      </div>
      <button type="submit" className="min-h-11 justify-self-start rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700">عرض التقرير</button>
    </form>
    {error && <p role="alert" className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-rose-800">{error}</p>}
    {!report && !error && <p role="status">جارٍ تحميل تقرير الإنجاز…</p>}
    {report && <>
      <dl className={card + ' grid-cols-1 sm:grid-cols-3'}>
        <div><dt className="text-slate-600">الإنجازات المحتسبة</dt><dd className="text-xl font-bold tabular-nums">{report.totals.counted}</dd></div>
        <div><dt className="text-slate-600">بانتظار الاعتماد</dt><dd className="text-xl font-bold tabular-nums">{report.totals.pending}</dd></div>
        <div><dt className="text-slate-600">أعمال موثّقة من الجسر</dt><dd className="text-xl font-bold tabular-nums">{report.cgCount}</dd></div>
      </dl>
      <section className={card} aria-labelledby="personal-work-details">
        <h2 id="personal-work-details" className="font-bold">تفاصيل الإنجازات</h2>
        {!report.items.length && <p className="text-slate-600">لا توجد إنجازات تطابق الفترة والمصدر المحددين.</p>}
        {report.items.length > 0 && <ul className="divide-y divide-slate-200">
          {report.items.slice(0, limit).map(item => <li key={item.kind + ':' + item.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 py-3">
            <div className="min-w-0 break-words"><div className="font-semibold" dir="auto">{item.title}</div>
              <p className="text-slate-600">{arabicDate(item.workDate)} · {sources[item.kind]}</p></div>
            <span className="rounded-lg bg-slate-100 px-2 py-1 text-xs text-slate-700">{statuses[item.status]}</span>
          </li>)}
        </ul>}
        {limit < report.items.length && <button type="button" onClick={() => setLimit(value => value + 25)}
          className="min-h-11 justify-self-start rounded-lg border border-slate-300 px-3 font-semibold hover:bg-slate-50">عرض المزيد</button>}
      </section>
    </>}
  </div>;
}
