import { useEffect, useState } from 'react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { FilterTabs } from '../components/common/FilterTabs';
import { useLiveData } from '../hooks/useLiveData';
import { apiFetch } from '../services/http';
import { dataStore } from '../services/dataStore';
import { apiService } from '../services/api';
import { addDaysIso, arabicDate, stationTimeZone } from '../shared/dates';
import { departmentName, departmentsOf } from '../shared/departments';
import { stationWall } from '../shared/stationTime';
import { stationsOf } from '../shared/stations';
import { moveWorkLogMonth, workLogPeriodBounds } from '../shared/workLogListFilters';
import type { User } from '../types';

type Period = 'day' | 'week' | 'month';
type Shift = { id: string; date: string; departmentId: string; stationId?: string; isLead?: boolean; label: string; start: string; end: string };
type ScheduleResult = { query: string; shifts: Shift[]; error?: string };
const tabs: { id: Period; label: string }[] = [
  { id: 'day', label: 'يوم' }, { id: 'week', label: 'أسبوع' }, { id: 'month', label: 'شهر' },
];
const button = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50';

export function MyRosterView({ currentUser }: { currentUser: User }) {
  useLiveData(['settings']);
  const settings = apiService.getSettings();
  const zone = stationTimeZone(settings.defaultTimezone) ?? 'UTC';
  const today = stationWall(Date.now(), zone).date;
  const [date, setDate] = useState(today);
  const [period, setPeriod] = useState<Period>('week');
  const range = workLogPeriodBounds(date, period) ?? { from: date, to: date };
  const departments = departmentsOf(settings);
  const stations = stationsOf(settings);
  const [result, setResult] = useState<ScheduleResult>();
  const [refresh, setRefresh] = useState(0);
  const query = new URLSearchParams(range).toString();
  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<{ shifts: Shift[] }>('/api/v1/my-roster?' + query, { cache: 'no-store', signal: controller.signal })
      .then(data => { if (!controller.signal.aborted) setResult({ query, shifts: data.shifts }); })
      .catch(error => {
        if (!controller.signal.aborted) setResult({ query, shifts: [], error: error instanceof Error ? error.message : 'تعذّر تحميل جدول الدوام.' });
      });
    return () => controller.abort();
  }, [query, refresh]);
  useEffect(() => {
    const reload = () => setRefresh(value => value + 1);
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'data-changed' && event.collections.some(key => key === 'roster' || key === 'rosterPlans')) reload();
    });
    window.addEventListener('focus', reload);
    return () => { unsubscribe(); window.removeEventListener('focus', reload); };
  }, []);
  const current = result?.query === query ? result : undefined;
  const shifts = [...(current?.shifts ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  const move = (step: -1 | 1) => setDate(current => period === 'month'
    ? moveWorkLogMonth(current, step) : addDaysIso(current, (period === 'week' ? 7 : 1) * step));

  return <section className="grid min-w-0 gap-4" aria-labelledby="my-roster-title">
    <header>
      <h1 id="my-roster-title" className="text-xl font-bold">جدول دوامي</h1>
      <p className="mt-2 text-sm text-slate-600">وردياتي ومواعيدها حسب توقيت المحطة</p>
    </header>
    <div className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white">
      <div className="grid gap-3 p-4 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
        <FilterTabs<Period> tabs={tabs} label="فترة جدول دوامي" active={period} onChange={setPeriod} />
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="التنقل بين فترات الدوام">
          <button type="button" className={button} aria-label="الفترة السابقة" onClick={() => move(-1)}><ChevronRight size={17} aria-hidden="true" /></button>
          <button type="button" className={button} onClick={() => setDate(today)}>الفترة الحالية</button>
          <button type="button" className={button} aria-label="الفترة التالية" onClick={() => move(1)}><ChevronLeft size={17} aria-hidden="true" /></button>
        </div>
      </div>
      <p className="px-4 text-sm font-bold" aria-live="polite">
        <time dateTime={range.from}>{arabicDate(range.from)}</time>
        {range.to !== range.from && <> إلى <time dateTime={range.to}>{arabicDate(range.to)}</time></>}
      </p>
      {!current ? <p role="status" className="border-t border-slate-200 px-4 py-5 text-sm">جارٍ تحميل جدول الدوام…</p>
        : current.error ? <div className="grid justify-items-start gap-2 border-t border-slate-200 px-4 py-5">
          <p role="alert" className="text-sm text-rose-700">{current.error}</p>
          <button type="button" className={button} onClick={() => { setResult(undefined); setRefresh(value => value + 1); }}>إعادة المحاولة</button>
        </div> : shifts.length ? <ul aria-label="وردياتي" className="divide-y divide-slate-200 border-t border-slate-200">
        {shifts.map(shift => <li key={shift.id} className="grid min-w-0 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 break-words font-bold">
              <span>{shift.label}{shift.isLead && ' · مسؤول الوردية'}</span>
              {shift.date === today && <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700">اليوم</span>}
            </p>
            <p className="break-words text-xs text-slate-600">{[departmentName(shift.departmentId, departments),
              stations.find(station => station.id === (shift.stationId || currentUser.stationId))?.name].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="flex flex-wrap items-baseline gap-2 text-sm">
            <time dateTime={shift.date}>{arabicDate(shift.date)}</time>
            {shift.start && shift.end && <>
              <bdi className="font-mono tabular-nums">{shift.start} – {shift.end}</bdi>
              {shift.end < shift.start && <span className="text-xs text-slate-600">حتى اليوم التالي</span>}
            </>}
          </div>
        </li>)}
      </ul> : <p role="status" className="border-t border-slate-200 px-4 py-5 text-sm text-slate-700">
        لا توجد ورديات مجدولة لك في هذه الفترة.
      </p>}
    </div>
  </section>;
}
