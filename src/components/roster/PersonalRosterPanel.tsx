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
  return { range, today, period, setPeriod, move, reset: () => setDate(today) };
}

function CalendarRange({ from, to }: RosterDateRange) {
  return <><time dateTime={from}>{arabicDate(from)}</time>
    {to !== from && <> إلى <time dateTime={to}>{arabicDate(to)}</time></>}
  </>;
}

export function PersonalRosterPanel({ calendar, zone, result, retry, embedded }: {
  calendar: ReturnType<typeof useRosterPeriod>;
  zone: string;
  result?: PersonalRosterDisplay;
  retry?: () => void;
  embedded?: boolean;
}) {
  const titleId = useId();
  const { range, today, period, setPeriod, move, reset } = calendar;
  const shifts = [...(result?.shifts ?? [])].sort((a, b) => a.date.localeCompare(b.date) || a.start.localeCompare(b.start));
  const missing = result?.missing ?? [];
  const savedAt = result?.fetchedAt && new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: zone })
    .format(new Date(result.fetchedAt));
  const Title = embedded ? 'h2' : 'h1';
  return <section className="grid min-w-0 gap-4" aria-labelledby={titleId}>
    <header>
      <Title id={titleId} className="text-xl font-bold">جدول دوامي</Title>
      <p className="mt-2 text-sm text-slate-600">وردياتي ومواعيدها حسب توقيت المحطة</p>
    </header>
    <div className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white">
      <div className="grid gap-3 p-4 sm:flex sm:flex-wrap sm:items-center sm:justify-between">
        <FilterTabs<Period> tabs={tabs} label="فترة جدول دوامي" active={period} onChange={setPeriod} />
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="التنقل بين فترات الدوام">
          <button type="button" className={button} aria-label="الفترة السابقة" onClick={() => move(-1)}><ChevronRight size={17} aria-hidden="true" /></button>
          <button type="button" className={button} onClick={reset}>الفترة الحالية</button>
          <button type="button" className={button} aria-label="الفترة التالية" onClick={() => move(1)}><ChevronLeft size={17} aria-hidden="true" /></button>
        </div>
      </div>
      <p className="px-4 text-sm font-bold" aria-live="polite"><CalendarRange {...range} /></p>
      {result?.cached && savedAt && <p role="status" className="flex items-start gap-2 border-t border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-700">
        <CloudDownload size={16} className="mt-0.5 shrink-0" aria-hidden="true" />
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
        </div> : shifts.length ? <ul aria-label="وردياتي" className="divide-y divide-slate-200 border-t border-slate-200">
        {shifts.map(shift => <li key={shift.id} className="grid min-w-0 gap-2 px-4 py-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
          <div className="min-w-0">
            <p className="flex flex-wrap items-center gap-2 break-words font-bold">
              <span>{shift.label}{shift.isLead && ' · مسؤول الوردية'}</span>
              {shift.date === today && <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700">اليوم</span>}
            </p>
            <p className="break-words text-xs text-slate-600">{[shift.departmentLabel, shift.stationLabel].filter(Boolean).join(' · ')}</p>
          </div>
          <div className="flex flex-wrap items-baseline gap-2 text-sm">
            <time dateTime={shift.date}>{arabicDate(shift.date)}</time>
            {shift.start && shift.end && <>
              <bdi className="font-mono tabular-nums">{shift.start} – {shift.end}</bdi>
              {shift.end < shift.start && <span className="text-xs text-slate-600">حتى اليوم التالي</span>}
            </>}
          </div>
        </li>)}
      </ul> : !missing.length && <p role="status" className="border-t border-slate-200 px-4 py-5 text-sm text-slate-700">
        لا توجد ورديات مجدولة لك في هذه الفترة.
      </p>}
    </div>
  </section>;
}
