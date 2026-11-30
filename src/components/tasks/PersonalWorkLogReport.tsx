import { useEffect, useState } from 'react';
import { ClipboardList, FileText, Radio, Video } from 'lucide-react';
import { addDaysIso, arabicDate, stationTimeZone } from '../../shared/dates';
import { stationWall } from '../../shared/stationTime';
import { apiService } from '../../services/api';
import { ApiError, apiFetch } from '../../services/http';
import { WORK_LOG_SEARCH_LIMIT, workLogClock, type WorkLogSort } from '../../shared/workLogListFilters';
import { WorkLogTimeFields } from './WorkLogTimeFields';
import type { PersonalWorkLog, PersonalWorkLogItem } from '../../shared/personalWorkLog';

type Period = 'today' | 'week' | 'month' | 'custom';
type Source = '' | 'assignments' | 'cg' | 'manual';
type Filters = { period: Period; from: string; to: string; source: Source; q: string; sort: WorkLogSort; timeFrom: string; timeTo: string };
type ReportState = { kind: 'loading' } | { kind: 'error'; message: string } | { kind: 'ready'; report: PersonalWorkLog };
const initialFilters: Filters = { period: 'week', from: '', to: '', source: '', q: '', sort: 'recent', timeFrom: '', timeTo: '' };
const control = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const secondary = 'min-h-11 rounded-lg border border-slate-300 px-3 font-semibold text-blue-700 hover:bg-blue-50';
const periods: Record<Period, string> = { today: 'اليوم', week: 'هذا الأسبوع', month: 'هذا الشهر', custom: 'فترة مخصصة' };
const sourceFilters: Record<Source, string> = { '': 'كل الأعمال', assignments: 'المهام والتكليفات', cg: 'الموجز والعواجل والشريط', manual: 'إدخال يدوي' };
const sources = {
  manual: { label: 'إدخال يدوي', icon: FileText },
  task: { label: 'مهمة مكتملة', icon: ClipboardList },
  productionCard: { label: 'تكليف منجز', icon: ClipboardList },
  cgBulletin: { label: 'إعداد موجز', icon: Video },
  cgDaily: { label: 'متابعة العواجل والشريط', icon: Radio },
} satisfies Record<PersonalWorkLogItem['kind'], { label: string; icon: typeof FileText }>;
const statuses: Record<PersonalWorkLogItem['status'], { label: string; tone: string }> = {
  recorded: { label: 'مسجّل', tone: 'bg-slate-100 text-slate-700' },
  pending: { label: 'بانتظار الاعتماد', tone: 'bg-amber-50 text-amber-800' },
  approved: { label: 'معتمد', tone: 'bg-emerald-50 text-emerald-800' },
  returned: { label: 'معاد للتعديل', tone: 'bg-rose-50 text-rose-800' },
};
const number = new Intl.NumberFormat('ar');

function reportRequest(filters: Filters) {
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) ?? 'UTC';
  const today = stationWall(Date.now(), zone).date;
  const weekStart = addDaysIso(today, -((new Date(today + 'T00:00:00Z').getUTCDay() + 1) % 7));
  const from = { today, week: weekStart, month: today.slice(0, 8) + '01', custom: filters.from }[filters.period];
  const to = filters.period === 'custom' ? filters.to : today;
  const { source, sort, timeFrom, timeTo } = filters;
  const q = filters.q.trim();
  const params = new URLSearchParams({ from, to, sort });
  for (const [key, value] of Object.entries({ source, q, timeFrom, timeTo })) {
    if (value) params.set(key, value);
  }
  return { query: params.toString(), from, to, source, sort, q, timeFrom, timeTo, zone };
}

export function PersonalWorkLogReport() {
  const [filters, setFilters] = useState(initialFilters);
  const [applied, setApplied] = useState(() => reportRequest(initialFilters));
  const [state, setState] = useState<ReportState>({ kind: 'loading' });
  const [limit, setLimit] = useState(25);
  const loading = state.kind === 'loading';

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<PersonalWorkLog>('/api/v1/work-log/mine?' + applied.query, { signal: controller.signal })
      .then(report => { if (!controller.signal.aborted) setState({ kind: 'ready', report }); })
      .catch(error => {
        if (controller.signal.aborted) return;
        const message = error instanceof ApiError && error.status < 500
          ? error.message : 'تعذّر تحميل تقرير الإنجاز. تحقق من الاتصال ثم أعد المحاولة.';
        setState({ kind: 'error', message });
      });
    return () => controller.abort();
  }, [applied]);

  const load = (request: ReturnType<typeof reportRequest>) => {
    setLimit(25);
    setState({ kind: 'loading' });
    setApplied({ ...request });
  };
  const clearSource = () => {
    setFilters(current => ({ ...current, source: '' }));
    const params = new URLSearchParams(applied.query);
    params.delete('source');
    load({ ...applied, query: params.toString(), source: '' });
  };
  return <div className="grid min-w-0 gap-4">
    <form aria-label="تصفية تقرير الإنجاز" className="grid min-w-0 items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-2 sm:p-5"
      onSubmit={event => { event.preventDefault(); if (!loading) load(reportRequest(filters)); }}>
      <label className="grid min-w-0 gap-1 font-semibold">الفترة
        <select className={control} value={filters.period} onChange={event => setFilters({ ...filters, period: event.target.value as Period })}>
          {Object.entries(periods).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 font-semibold">مصدر الإنجاز
        <select className={control} value={filters.source} onChange={event => setFilters({ ...filters, source: event.target.value as Source })}>
          {Object.entries(sourceFilters).map(([value, label]) => <option value={value} key={value}>{label}</option>)}
        </select>
      </label>
      {filters.period === 'custom' && <div className="grid min-w-0 gap-3 sm:col-span-2 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 font-semibold">من تاريخ
          <input type="date" className={control} value={filters.from} max={filters.to || undefined} required
            onChange={event => setFilters({ ...filters, from: event.target.value })} />
        </label>
        <label className="grid min-w-0 gap-1 font-semibold">إلى تاريخ
          <input type="date" className={control} value={filters.to} min={filters.from || undefined} required
            onChange={event => setFilters({ ...filters, to: event.target.value })} />
        </label>
      </div>}
      <label className="grid min-w-0 gap-1 font-semibold">بحث تقرير الإنجاز
        <input type="search" className={control} maxLength={WORK_LOG_SEARCH_LIMIT} value={filters.q} placeholder="عنوان أو محتوى"
          onChange={event => setFilters({ ...filters, q: event.target.value })} />
      </label>
      <label className="grid min-w-0 gap-1 font-semibold">ترتيب نتائج التقرير
        <select className={control} value={filters.sort} onChange={event => setFilters({ ...filters, sort: event.target.value as WorkLogSort })}>
          <option value="recent">الأحدث أولًا</option><option value="oldest">الأقدم أولًا</option><option value="title">حسب العنوان</option>
        </select>
      </label>
      <WorkLogTimeFields className="sm:col-span-2" control={control} values={{ timeFrom: filters.timeFrom, timeTo: filters.timeTo }}
        onChange={time => setFilters(current => ({ ...current, ...time }))} />
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button type="submit" disabled={loading} className="min-h-11 rounded-lg bg-blue-600 px-4 font-bold text-white hover:bg-blue-700 disabled:opacity-60">
          عرض التقرير
        </button>
        {(filters.period !== 'week' || filters.source || filters.q || filters.sort !== 'recent' || filters.timeFrom || filters.timeTo) &&
          <button type="button" disabled={loading} className={secondary} onClick={() => { setFilters(initialFilters); load(reportRequest(initialFilters)); }}>مسح تصفية التقرير</button>}
      </div>
    </form>

    {loading && <p role="status" className="rounded-xl border border-slate-200 bg-white p-4 text-slate-700">جارٍ تحميل تقرير الإنجاز…</p>}
    {state.kind === 'error' && <div className="grid justify-items-start gap-3 rounded-xl border border-rose-200 bg-rose-50 p-4 text-rose-800">
      <p role="alert">{state.message}</p>
      <button type="button" onClick={() => load(applied)} className="min-h-11 rounded-lg border border-rose-200 bg-white px-3 font-semibold text-rose-800 hover:border-rose-400">إعادة المحاولة</button>
    </div>}
    {state.kind === 'ready' && <ReportResults report={state.report} applied={applied} limit={limit}
      onMore={() => setLimit(value => value + 25)} onClearSource={clearSource} />}
  </div>;
}

function ReportResults({ report, applied, limit, onMore, onClearSource }: {
  report: PersonalWorkLog; applied: ReturnType<typeof reportRequest>; limit: number;
  onMore: () => void; onClearSource: () => void;
}) {
  const shown = report.items.slice(0, limit);
  const groups = new Map<string, PersonalWorkLogItem[]>();
  for (const item of shown) {
    const group = applied.sort === 'title' ? '' : item.workDate;
    const entries = groups.get(group);
    if (entries) entries.push(item);
    else groups.set(group, [item]);
  }

  return <section className="min-w-0 rounded-xl border border-slate-200 bg-white" aria-labelledby="personal-work-details">
    <header className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 px-4 py-4 sm:px-5">
      <h2 id="personal-work-details" className="text-base font-bold">تفاصيل الإنجازات</h2>
      <p className="text-xs text-slate-600">
        <time dateTime={applied.from}>{arabicDate(applied.from)}</time>
        {applied.to !== applied.from && <> إلى <time dateTime={applied.to}>{arabicDate(applied.to)}</time></>}
        {' · '}{sourceFilters[applied.source]}
        {applied.q && <> · بحث: <bdi className="break-all">{applied.q}</bdi></>}
        {(applied.timeFrom || applied.timeTo) && <> · <bdi>{applied.timeFrom || '00:00'} – {applied.timeTo || '23:59'}</bdi></>}
      </p>
    </header>
    <dl className="grid grid-cols-2 gap-x-4 gap-y-3 border-y border-slate-200 bg-slate-50 px-4 py-3 sm:grid-cols-4 sm:px-5">
      {[
        ['الإنجازات المحتسبة', report.totals.counted],
        ['بانتظار الاعتماد', report.totals.pending],
        ['معادة للتعديل', report.totals.returned],
        ['أعمال موثّقة من الجسر', report.cgCount],
      ].map(([label, value]) => <div key={label}>
        <dt className="text-xs text-slate-700">{label}</dt>
        <dd className="text-lg font-bold tabular-nums">{number.format(Number(value))}</dd>
      </div>)}
    </dl>
    {!shown.length && <div className="grid justify-items-start gap-3 px-4 py-5 text-slate-700 sm:px-5">
      <p role="status">لا توجد إنجازات تطابق الفترة والمصدر المحددين.</p>
      {applied.source && <button type="button" className={secondary} onClick={onClearSource}>عرض كل المصادر</button>}
    </div>}
    {Array.from(groups, ([day, items]) => <div key={day} className="border-b border-slate-200 last:border-b-0">
      {day && <h3 className="px-4 pt-3 text-xs font-semibold text-slate-600 sm:px-5"><time dateTime={day}>{arabicDate(day)}</time></h3>}
      <ul className="divide-y divide-slate-200 px-4 sm:px-5">
        {items.map(item => {
          const source = sources[item.kind];
          const status = statuses[item.status];
          const time = (applied.timeFrom || applied.timeTo) && workLogClock(item.activityAt, applied.zone);
          return <li key={item.kind + ':' + item.id} className="grid min-w-0 items-center gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]">
            <div className="min-w-0 space-y-1">
              <p className="break-words font-semibold leading-relaxed" dir="auto">{item.title}</p>
              <p className="flex flex-wrap items-center gap-1.5 text-xs text-slate-600">
                <source.icon size={14} aria-hidden="true" className="shrink-0" />{item.profile === 'photography' ? 'تصوير' : source.label}
                {typeof item.minutes === 'number' && <span>{number.format(item.minutes)} دقيقة</span>}
                {!day && <time dateTime={item.workDate}>{arabicDate(item.workDate)}</time>}
                {time && <bdi>{time}</bdi>}
              </p>
            </div>
            <span className={'w-fit rounded-lg px-2 py-1 text-xs font-semibold ' + status.tone}>{status.label}</span>
          </li>;
        })}
      </ul>
    </div>)}
    {limit < report.items.length && <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 sm:px-5">
      <p className="text-xs text-slate-600">يُعرض {number.format(shown.length)} من {number.format(report.items.length)}</p>
      <button type="button" onClick={onMore} className={secondary}>عرض المزيد</button>
    </div>}
  </section>;
}
