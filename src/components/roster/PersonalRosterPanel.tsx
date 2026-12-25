import { LeaveBadge } from './RosterLeavePanel';
import { leaveOverlapsShift, type LeavePeriod } from '../../shared/rosterLeaves';
import { useId, useState } from 'react';
import { ChevronLeft, ChevronRight, CloudDownload } from 'lucide-react';
import { addDaysIso, arabicDate } from '../../shared/dates';
import type { PersonalRosterShift, RosterDateRange } from '../../shared/personalRosterCache';
import { stationWall } from '../../shared/stationTime';
import { moveWorkLogMonth, workLogPeriodBounds } from '../../shared/workLogListFilters';
import { FilterTabs } from '../common/FilterTabs';

type Period = 'day' | 'week' | 'month';
export type PersonalRosterDisplay = {
  shifts: PersonalRosterShift[];
  fetchedAt?: string;
  cached?: boolean;
  missing?: RosterDateRange[];
  error?: string;
};
const tabs: { id: Period; label: string }[] = [
  { id: 'day', label: 'يوم' }, { id: 'week', label: 'أسبوع' }, { id: 'month', label: 'شهر' },
];
const button = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50';

export function useRosterPeriod(zone: string) {
  const today = stationWall(Date.now(), zone).date;
  const [date, setDate] = useState(today);
  const [period, setPeriod] = useState<Period>('week');
  const range = workLogPeriodBounds(date, period) ?? { from: date, to: date };
  const move = (step: -1 | 1) => setDate(current => period === 'month'
    ? moveWorkLogMonth(current, step) : addDaysIso(current, (period === 'week' ? 7 : 1) * step));
  return { range, today, period, setPeriod, setDate, move, reset: () => setDate(today) };
}

function CalendarRange({ from, to }: RosterDateRange) {
  return <><time dateTime={from}>{arabicDate(from)}</time>
    {to !== from && <> إلى <time dateTime={to}>{arabicDate(to)}</time></>}
  </>;
}

export function PersonalRosterPanel({ calendar, zone, result, retry, embedded, approvedLeaves = [] }: {
  calendar: ReturnType<typeof useRosterPeriod>;
  zone: string;
  result?: PersonalRosterDisplay;
  retry?: () => void;
  embedded?: boolean;
  approvedLeaves?: LeavePeriod[];
}) {
  const titleId = useId();
  const { range, today, period, setPeriod, move, reset } = calendar;
  const shifts = [...(result?.shifts ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  const missing = result?.missing ?? [];
  const savedAt = result?.fetchedAt && new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone })
    .format(new Date(result.fetchedAt));
  const Title = embedded ? 'h2' : 'h1';
  return <section className="grid min-w-0 gap-4" aria-labelledby={titleId}>
    <header className="workspace-heading">
      <div>
        <Title id={titleId} className="text-xl font-bold text-slate-900">جدول دوامي</Title>
        <p className="mt-1 text-xs text-slate-600">وردياتي ومواعيدها حسب توقيت المحطة</p>
      </div>
    </header>
    <div className="midone-panel midone-personal-roster grid min-w-0 gap-3 rounded-2xl border border-slate-200/90 bg-white shadow-2xs overflow-hidden">
      <div className="grid gap-3 px-4 pt-4 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
        <FilterTabs<Period> tabs={tabs} label="فترة جدول دوامي" active={period} onChange={setPeriod} />
        <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 sm:flex sm:flex-wrap" role="group" aria-label="التنقل بين فترات الدوام">
          <button type="button" className={button} aria-label="الفترة السابقة" onClick={() => move(-1)}><ChevronRight size={17} aria-hidden="true" /></button>
          <button type="button" className={button} onClick={reset}>الفترة الحالية</button>
          <button type="button" className={button} aria-label="الفترة التالية" onClick={() => move(1)}><ChevronLeft size={17} aria-hidden="true" /></button>
        </div>
      </div>
      <p className="px-4 text-sm font-bold tabular-nums text-slate-800 max-sm:text-center" aria-live="polite" aria-atomic="true"><CalendarRange {...range} /></p>
      {result?.cached && savedAt && <p role="status" className="flex items-start gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
        <CloudDownload size={16} className="mt-0.5 shrink-0 text-blue-700" aria-hidden="true" />
        <span>نسخة على الجهاز · آخر تحديث للجدول <time dateTime={result.fetchedAt}>{savedAt}</time></span>
      </p>}
      {missing.length > 0 && <div role="status" className="border-t border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-950">
        <p className="font-semibold">{savedAt ? 'هذه الفترة غير محفوظة بالكامل على الجهاز' : 'هذه الفترة غير محفوظة على الجهاز'}</p>
        {missing.map(period => <p key={period.from}><CalendarRange {...period} /></p>)}
        <p>اتصل بالشبكة لتحديث جدولك وحفظ الورديات المتاحة.</p>
      </div>}
      {!result ? <p role="status" className="border-t border-slate-200 px-4 py-5 text-sm">جارٍ تحميل جدول الدوام…</p>
        : result.error ? <div className="grid justify-items-start gap-2 border-t border-slate-200 px-4 py-5">
          <p role="alert" className="text-sm text-rose-700">{result.error}</p>
          {retry && <button type="button" className={button} onClick={retry}>إعادة المحاولة</button>}
        </div> : shifts.length ? <ul aria-label="وردياتي" className="divide-y divide-slate-200/80 border-t border-slate-200/80">
        {shifts.map(shift => <li key={shift.id} className={`grid min-w-0 gap-2 px-4 py-3.5 transition-colors sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center ${shift.date === today ? 'bg-blue-50/40' : 'hover:bg-slate-50/70'}`}>
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 break-words font-bold text-slate-900">
              <span>{shift.label}{shift.isLead && ' · مسؤول الوردية'}</span>
              {approvedLeaves.some(leave => leaveOverlapsShift(leave, { date: shift.date, shift: 'MORNING', startTime: shift.start, endTime: shift.end })) && <LeaveBadge />}
              {shift.date === today && <span className="inline-flex items-center rounded-full border border-blue-200 bg-blue-50 px-2.5 py-0.5 text-2xs font-bold text-blue-800">اليوم</span>}
            </p>
            <p className="mt-0.5 break-words text-xs text-slate-600">{[shift.departmentLabel, shift.stationLabel].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="flex flex-wrap items-baseline gap-2.5 text-sm text-slate-700">
            <time dateTime={shift.date} className="font-semibold">{arabicDate(shift.date)}</time>
            {shift.start && shift.end && <>
              <bdi dir="ltr" className="rounded-lg bg-slate-100 px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-slate-800">{shift.start} – {shift.end}</bdi>
              {shift.end < shift.start && <span className="text-xs text-slate-600">حتى اليوم التالي</span>}
            </>}
          </div>
        </li>)}
      </ul> : !missing.length && <p role="status" className="border-t border-slate-200 px-4 py-6 text-center text-sm font-semibold text-slate-600">
        لا توجد ورديات مجدولة لك في هذه الفترة.
      </p>}
    </div>
  </section>;
}
