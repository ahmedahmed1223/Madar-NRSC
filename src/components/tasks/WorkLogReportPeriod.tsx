import { GregorianDateField } from '../common/GregorianDateReadback';
import { useState } from 'react';
import { CalendarDays, ChevronLeft, ChevronRight } from 'lucide-react';
import { addDaysIso, arabicDate } from '../../shared/dates';
import { moveWorkLogMonth, type WorkLogPeriod } from '../../shared/workLogListFilters';

const labels = { day: 'اليوم', week: 'الأسبوع', month: 'الشهر', custom: 'مخصصة', all: 'الكل' };
const control = 'min-h-11 min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
type Range = { from: string; to: string };

export function WorkLogReportPeriod({ period, range, today, onApply }: {
  period: WorkLogPeriod; range: Range; today: string;
  onApply: (period: WorkLogPeriod, date: string, range?: Range) => void;
}) {
  const [draft, setDraft] = useState<Range>();
  const shift = (direction: number) => onApply(period, period === 'month'
    ? moveWorkLogMonth(range.from, direction) : addDaysIso(range.from, direction * (period === 'week' ? 7 : 1)));
  return <section aria-label="فترة المتابعة" className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-white p-1 sm:p-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div data-madar-tabs="" role="group" aria-label="فترة التقارير" className="flex w-full flex-wrap gap-1 rounded-xl bg-slate-100 p-1 sm:w-auto">
        {(Object.keys(labels) as WorkLogPeriod[]).map(id => <button type="button" key={id}
          aria-pressed={period === id} aria-expanded={id === 'custom' ? !!draft : undefined}
          className={'min-h-11 flex-1 whitespace-nowrap rounded-lg px-1 text-xs font-semibold sm:px-4 sm:text-sm ' +
            (period === id ? 'bg-blue-700 text-white' : 'text-slate-700 hover:bg-white')}
          onClick={() => {
            if (id === 'custom') return setDraft(draft ? undefined : { from: range.from || today, to: range.to || today });
            setDraft(undefined);
            onApply(id, today);
          }}>{labels[id]}</button>)}
      </div>
      <div className="flex min-w-0 basis-full items-center justify-between gap-1 sm:basis-auto">
        {period !== 'custom' && period !== 'all' && <button type="button" aria-label="الفترة السابقة"
          className={control} onClick={() => shift(-1)}><ChevronRight size={17} aria-hidden /></button>}
        <p role="status" className="flex min-w-0 flex-wrap items-center justify-center gap-1 text-xs font-medium text-slate-700 sm:text-sm">
          <CalendarDays size={16} className="hidden sm:block" aria-hidden />
          {!range.from && !range.to ? 'كل التواريخ' : <>
            {range.from && <time dateTime={range.from}>{arabicDate(range.from)}</time>}
            {range.from && !range.to && 'فصاعدًا'}
            {range.to && range.to !== range.from && <>إلى <time dateTime={range.to}>{arabicDate(range.to)}</time></>}
          </>}
        </p>
        {period !== 'custom' && period !== 'all' && <button type="button" aria-label="الفترة التالية"
          className={control} onClick={() => shift(1)}><ChevronLeft size={17} aria-hidden /></button>}
      </div>
    </div>
    {draft && <form className="grid min-w-0 grid-cols-2 items-end gap-2 sm:grid-cols-[1fr_1fr_auto_auto]"
      onSubmit={event => { event.preventDefault(); onApply('custom', today, draft); setDraft(undefined); }}>
      <label className="grid min-w-0 gap-1 text-xs">بداية الفترة<GregorianDateField type="date" required className={control}
        value={draft.from} max={draft.to || undefined} onChange={e => setDraft({ ...draft, from: e.target.value })} /></label>
      <label className="grid min-w-0 gap-1 text-xs">نهاية الفترة<GregorianDateField type="date" required className={control}
        value={draft.to} min={draft.from || undefined} onChange={e => setDraft({ ...draft, to: e.target.value })} /></label>
      <button className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white">تطبيق الفترة</button>
      <button type="button" className={control} onClick={() => setDraft(undefined)}>إلغاء</button>
    </form>}
  </section>;
}
