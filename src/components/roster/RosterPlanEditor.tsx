import { UserNameSelect } from '../common/UserNameSelect';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { useState, type FormEvent } from 'react';
import { Plus, X } from 'lucide-react';
import { addDaysIso, arabicDate } from '../../shared/dates';
import { MAX_ROSTER_INTERVAL_WEEKS, MAX_ROSTER_PLAN_SLOTS, rosterPlanRecordError, rosterPlanRunsOn, type RosterPlan, type RosterShiftType } from '../../shared/rosterPlans';
import type { User } from '../../types';
import { useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';

export const rosterPanel = 'min-w-0 rounded-xl border border-slate-200 bg-white p-4 sm:p-5';
export const rosterButton = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50';
export const rosterPrimary = 'inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-4 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';
export const rosterInput = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm';
export const rosterLabel = 'grid min-w-0 gap-1 text-sm font-semibold';
export const rosterDays = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];
export const rosterEndNote = (start: string, end: string) => end < start ? 'اليوم التالي' : '';

type Period = 'day' | 'week' | 'month';
const weekday = (date: string) => new Date(date + 'T12:00:00Z').getUTCDay();

export function RosterPlanEditor({ original, shifts, employees, minDate, mode, onSave, onClose, busy }: {
  original: RosterPlan; shifts: RosterShiftType[]; employees: User[]; minDate: string; mode: 'create' | 'edit' | 'revision';
  onSave: (plan: RosterPlan) => void; onClose: () => void; busy: boolean;
}) {
  const revision = mode === 'revision';
  const title = revision ? 'تعديل خطة الدوام' : mode === 'edit' ? 'تعديل الخطة المستقبلية' : 'خطة دوام جديدة';
  const [plan, setPlan] = useState(original);
  const [period, setPeriod] = useState<Period>('week');
  const [previewDate, setPreviewDate] = useState(original.startsOn);
  const [endLimited, setEndLimited] = useState(Boolean(original.endsOn));
  const [newShift, setNewShift] = useState('');
  const [error, setError] = useState('');
  const dirty = JSON.stringify(plan) !== JSON.stringify(original);
  const { confirmDiscard } = useUnsavedChangesGuard(dirty);
  const close = async () => { if (await confirmDiscard()) onClose(); };
  const update = (delta: Partial<RosterPlan>) => { setPlan({ ...plan, ...delta }); setError(''); };
  const available = shifts.filter(shift => !shift.archived && !plan.slots.some(slot => slot.shiftId === shift.id));
  const add = () => {
    const slot = available.find(shift => shift.id === newShift);
    if (!slot || plan.slots.length >= MAX_ROSTER_PLAN_SLOTS) return;
    update({ slots: [...plan.slots, { shiftId: slot.id, label: slot.label, start: slot.start, end: slot.end, weekdays: [0, 1, 2, 3, 4] }] });
    setNewShift('');
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    if (plan.slots.some(slot => !slot.weekdays.length)) {
      setError('اختر يومًا واحدًا على الأقل لكل وردية، أو أزل الوردية من الخطة.');
      return;
    }
    if (endLimited && (!plan.endsOn || plan.endsOn < plan.startsOn)) {
      setError('اختر تاريخ نهاية لا يسبق تاريخ البدء.');
      return;
    }
    const record = { ...plan, ...(endLimited ? {} : { endsOn: undefined }) };
    const problem = rosterPlanRecordError(record);
    if (problem) setError(problem);
    else onSave(record);
  };
  return <div className="grid min-w-0 items-start gap-4 xl:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]">
    <form onSubmit={submit} className={rosterPanel + ' space-y-4'} aria-label={title}>
      <header className="flex flex-wrap items-baseline justify-between gap-2">
        <h3 className="text-base font-bold">{revision ? 'تعديل الخطة من تاريخ' : mode === 'edit' ? 'تعديل الخطة المستقبلية' : 'إعداد خطة دوام'}</h3>
        <button type="button" className={rosterButton} disabled={busy} onClick={() => void close()}>إغلاق المحرر</button>
      </header>
      <fieldset disabled={busy} className="grid min-w-0 gap-3 border-y border-slate-200 py-3 sm:grid-cols-2">
        <span className={rosterLabel}>
          <UserNameSelect caption="نطاق التطبيق" className={rosterInput} disabled={mode !== 'create'} value={plan.employeeId ?? ''} onChange={event => update({ employeeId: event.target.value || undefined })}>
            <option value="">خطة القسم</option>
            {employees.map(employee => <option key={employee.id} value={employee.id}>استثناء · {employee.fullName}</option>)}
          </UserNameSelect>
        </span>
        <label className={rosterLabel}>التكرار كل
          <select className={rosterInput} value={plan.intervalWeeks} onChange={event => update({ intervalWeeks: Number(event.target.value) })}>
            {Array.from({ length: MAX_ROSTER_INTERVAL_WEEKS }, (_, index) => index + 1).map(weeks => <option key={weeks} value={weeks}>{weeks === 1 ? 'أسبوع' : weeks === 2 ? 'أسبوعين' : weeks + ' أسابيع'}</option>)}
          </select>
        </label>
        <label className={rosterLabel}>{revision ? 'تاريخ سريان التعديل' : 'يبدأ التطبيق من'}
          <GregorianDateField className={rosterInput} dir="ltr" type="date" required min={minDate} value={plan.startsOn} onChange={event => {
            update({ startsOn: event.target.value }); setPreviewDate(event.target.value);
          }} />
        </label>
        <div className="grid gap-1">
          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={endLimited} onChange={event => {
            setEndLimited(event.target.checked);
            update({ endsOn: event.target.checked ? plan.endsOn || plan.startsOn : undefined });
          }} />تحديد تاريخ نهاية</label>
          {endLimited && <label className={rosterLabel}>تاريخ النهاية
            <GregorianDateField className={rosterInput} type="date" dir="ltr" required min={plan.startsOn} value={plan.endsOn ?? ''} onChange={event => update({ endsOn: event.target.value })} />
          </label>}
        </div>
      </fieldset>
      <fieldset disabled={busy} className="min-w-0 space-y-2">
        <legend className="font-bold">ورديات الخطة</legend>
        {!plan.slots.length && <p className="text-sm text-slate-600">الخطة دون ورديات تحدد الراحة خلال فترة تطبيقها.</p>}
        {plan.slots.map(slot => {
          const current = shifts.find(shift => shift.id === slot.shiftId && !shift.archived);
          const newer = current && (current.start !== slot.start || current.end !== slot.end || current.label !== slot.label);
          return <div key={slot.shiftId} className="space-y-2 border-b border-slate-200 py-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0 break-words"><strong>{slot.label}</strong> <bdi className="tabular-nums">{slot.start} – {slot.end}</bdi>
              {rosterEndNote(slot.start, slot.end) && <span className="ms-1 text-xs text-slate-600">إلى اليوم التالي</span>}
            </div>
            <button type="button" className={rosterButton + ' text-rose-700'} aria-label={'إزالة وردية ' + slot.label + ' من الخطة'} onClick={() =>
              update({ slots: plan.slots.filter(item => item.shiftId !== slot.shiftId) })}><X size={16} aria-hidden="true" />إزالة</button>
          </div>
          {newer && <button type="button" className={rosterButton} onClick={() => update({ slots: plan.slots.map(item => item.shiftId === slot.shiftId
            ? { ...item, label: current.label, start: current.start, end: current.end } : item) })}>اعتماد ساعات الوردية الحالية</button>}
          <div className="flex flex-wrap gap-1.5" role="group" aria-label={'أيام ' + slot.label}>
            {rosterDays.map((day, index) => <label key={day} className={'inline-flex min-h-11 items-center gap-1.5 rounded-lg border px-2 text-sm ' + (slot.weekdays.includes(index) ? 'border-blue-300 bg-blue-50 text-blue-900' : 'border-slate-200')}>
              <input type="checkbox" checked={slot.weekdays.includes(index)} onChange={event => update({ slots: plan.slots.map(item => item.shiftId === slot.shiftId
                ? { ...item, weekdays: event.target.checked ? [...item.weekdays, index].sort() : item.weekdays.filter(value => value !== index) }
                : item) })} />{day}
            </label>)}
          </div>
        </div>;
        })}
        {available.length > 0 && <div className="flex flex-wrap items-end gap-2">
          <label className={rosterLabel + ' min-w-32 flex-1'}>الوردية
            <select className={rosterInput} value={newShift} onChange={event => setNewShift(event.target.value)}>
              <option value="">اختر وردية</option>{available.map(shift => <option key={shift.id} value={shift.id}>{shift.label} · {shift.start} – {shift.end}</option>)}
            </select>
          </label>
          <button type="button" className={rosterButton} disabled={!newShift || plan.slots.length >= MAX_ROSTER_PLAN_SLOTS} onClick={add}><Plus size={16} aria-hidden="true" />إضافة وردية</button>
        </div>}
        {!shifts.some(shift => !shift.archived) && <p className="text-sm text-slate-600">عرّف ساعات الوردية في «ساعات الورديات» لإضافتها إلى الخطط.</p>}
      </fieldset>
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
        {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
        <button className={rosterPrimary} disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'مراجعة الخطة وحفظها'}</button>
      </div>
    </form>
    <section className={rosterPanel + ' space-y-3'} aria-label="معاينة خطة الدوام">
      <h3 className="text-base font-bold">معاينة الخطة</h3>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className={rosterLabel}>عرض المعاينة<select className={rosterInput} value={period} onChange={event => setPeriod(event.target.value as Period)}>
          <option value="day">يوم</option><option value="week">أسبوع</option><option value="month">شهر</option>
        </select></label>
        <label className={rosterLabel}>تاريخ المعاينة<input className={rosterInput} dir="ltr" type={period === 'month' ? 'month' : 'date'}
          value={period === 'month' ? previewDate.slice(0, 7) : previewDate} onChange={event => setPreviewDate(event.target.value + (period === 'month' && event.target.value ? '-01' : ''))} /></label>
      </div>
      <RosterPlanPreview plan={plan} period={period} date={previewDate} />
    </section>
  </div>;
}

function RosterPlanPreview({ plan, period, date }: { plan: RosterPlan; period: Period; date: string }) {
  if (!date || !plan.startsOn) return <p className="text-sm text-slate-600">اختر تاريخ المعاينة والبدء.</p>;
  const first = period === 'month' ? date.slice(0, 7) + '-01' : date;
  const count = period === 'day' ? 1 : period === 'week' ? 7 : new Date(Date.UTC(Number(first.slice(0, 4)), Number(first.slice(5, 7)), 0)).getUTCDate();
  return <ol className="divide-y divide-slate-200 border-t border-slate-200">
    {Array.from({ length: count }, (_, index) => addDaysIso(first, index)).map(day => {
      const withinPlan = day >= plan.startsOn && (!plan.endsOn || day <= plan.endsOn);
      const slots = rosterPlanRunsOn(plan, day) ? plan.slots.filter(slot => slot.weekdays.includes(weekday(day))) : [];
      return <li key={day} className="grid gap-1 py-2 text-sm lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)]">
        <time dateTime={day} className="font-semibold">{arabicDate(day)}</time>
        {slots.length ? <div>{slots.map(slot => <p key={slot.shiftId} className="break-words">{slot.label} · <bdi className="tabular-nums">{slot.start} – {slot.end}</bdi>
          {slot.end < slot.start && <span className="ms-1 text-xs text-slate-600">اليوم التالي</span>}</p>)}</div>
          : <span className="text-slate-600">{withinPlan ? 'راحة' : 'خارج خطة التكرار'}</span>}
      </li>;
    })}
  </ol>;
}
