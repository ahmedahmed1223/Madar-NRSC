import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { User } from '../../types';
import { apiService } from '../../services/api';
import { confirmSaved } from '../../services/confirmSave';
import { confirmDialog, confirmNamedChanges } from '../../services/dialogs';
import { addDaysIso, arabicDate } from '../../shared/dates';
import { newId } from '../../shared/ids';
import { SHIFTS } from '../../shared/roster';
import { ROSTER_SHIFT_CATEGORIES, type RosterPlan, type RosterShiftCategory, type RosterShiftType } from '../../shared/rosterPlans';
import type { Station } from '../../shared/stations';
import { FilterTabs } from '../common/FilterTabs';
import { rosterButton, rosterEndNote, rosterInput, rosterLabel, rosterPanel, rosterPrimary, RosterPlanEditor } from './RosterPlanEditor';

type Tab = 'plans' | 'shifts';
type PlanDraft = { value: RosterPlan; mode: 'create' | 'edit' | 'revision'; versionOf?: RosterPlan };
const TABS = [{ id: 'plans', label: 'خطط التكرار' }, { id: 'shifts', label: 'ساعات الورديات' }] as const;

export function RosterPlanningPanel({ departmentId, departmentName, stations, preferredStationId, onStationChange, users, today }: {
  departmentId: string; departmentName: string; stations: Station[]; preferredStationId?: string; onStationChange?: (id: string) => void; users: User[]; today: string;
}) {
  const [tab, setTab] = useState<Tab>('plans');
  const [stationChoice, setStationChoice] = useState(preferredStationId ?? '');
  const [selected, setSelected] = useState<PlanDraft | null>(null);
  const [shiftDraft, setShiftDraft] = useState<RosterShiftType | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const station = stations.find(item => item.id === (onStationChange ? preferredStationId : stationChoice)) ?? stations[0];
  if (!station) return <p role="status" className={rosterPanel}>لا توجد محطة متاحة لإعداد الدوام لهذا القسم.</p>;
  const stationId = station.id;
  const records = apiService.getRosterPlans().filter(item => item.departmentId === departmentId && item.stationId === stationId);
  const shifts = records.filter(item => item.kind === 'shift');
  const employees = users.filter(user => user.stationId === stationId);
  const plans = records.filter(item => item.kind === 'plan').sort((a, b) => b.startsOn.localeCompare(a.startsOn));
  const subject = (record: RosterPlan) => record.employeeId
    ? employees.find(employee => employee.id === record.employeeId)?.fullName || 'موظف القسم'
    : 'القسم';
  const contextName = departmentName + ' · ' + station.name;
  const minDate = selected?.versionOf ? [addDaysIso(today, 1), addDaysIso(selected.versionOf.startsOn, 1)].sort().at(-1)! : addDaysIso(today, 1);

  async function perform(action: () => void, id: string, message: string, after?: () => void) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      action();
      const ok = await confirmSaved('rosterPlans', id, message);
      if (ok) after?.();
      else setError('لم يؤكد الخادم حفظ التعديل بعد. راجع الحالة قبل إعادة المحاولة.');
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : 'تعذّر حفظ خطة الدوام.');
    } finally { setBusy(false); }
  }
  function startPlan(plan?: RosterPlan, edit = false) {
    if (plan && edit) {
      setSelected({ mode: 'edit', value: plan });
    } else if (plan) {
      const startsOn = [addDaysIso(today, 1), addDaysIso(plan.startsOn, 1)].sort().at(-1)!;
      setSelected({ mode: 'revision', versionOf: plan, value: { ...plan, id: newId('roster-plan'), startsOn, endsOn: plan.endsOn && plan.endsOn >= startsOn ? plan.endsOn : undefined } });
    } else {
      setSelected({ mode: 'create', value: { kind: 'plan', id: newId('roster-plan'), departmentId, stationId, startsOn: addDaysIso(today, 1), intervalWeeks: 1, slots: [] } });
    }
    setError('');
  }
  async function savePlan(plan: RosterPlan) {
    if (plans.some(item => item.id !== plan.id && item.startsOn === plan.startsOn && item.employeeId === plan.employeeId)) {
      setError('لهذا النطاق خطة تبدأ في اليوم نفسه. اختر تاريخًا مختلفًا.');
      return;
    }
    const date = arabicDate(plan.startsOn);
    const timing = plan.endsOn ? 'حتى ' + arabicDate(plan.endsOn) : 'دون نهاية محددة';
    if (!await confirmNamedChanges([
      (selected?.mode === 'revision' ? 'تطبيق تعديل مستقبلي على خطة ' : selected?.mode === 'edit' ? 'تحديث الخطة المستقبلية لـ ' : 'حفظ خطة ') + '«' + subject(plan) + '» في «' + contextName + '».',
      'بدء السريان ' + date + ' · ' + timing + '.',
      plan.slots.length ? 'الورديات: ' + plan.slots.map(item => item.label).join('، ') + '.' : 'تحدد الخطة الراحة في فترة تطبيقها.',
    ])) return;
    await perform(() => apiService.saveRosterPlan(plan), plan.id, 'حُفظت خطة الدوام من ' + date, () => setSelected(null));
  }
  async function changeShift(shift: RosterShiftType) {
    const old = shifts.find(item => item.id === shift.id);
    if (!shift.label.trim() || shift.start === shift.end) { setError('أدخل اسمًا ووقت نهاية مختلفًا عن وقت البداية.'); return; }
    const value = { ...shift, label: shift.label.trim() };
    if (shifts.some(item => item.id !== value.id && !item.archived && item.label === value.label)) {
      setError('اختر اسمًا آخر للوردية.');
      return;
    }
    if (old) {
      const changes = [];
      if (old.label !== value.label) changes.push('إعادة تسمية «' + old.label + '» إلى «' + value.label + '».');
      if ((old.category ?? 'standard') !== (value.category ?? 'standard')) changes.push('تغيير نوع الوردية إلى ' + ROSTER_SHIFT_CATEGORIES[value.category ?? 'standard'] + '.');
      if (old.start !== value.start || old.end !== value.end) changes.push('تغيير ساعات «' + value.label + '» إلى ' + value.start + ' – ' + value.end + '.');
      if (changes.length && !await confirmNamedChanges(changes)) return;
    }
    await perform(() => apiService.saveRosterPlan(value), value.id, 'حُفظت ساعات الوردية', () => setShiftDraft(null));
  }
  async function archiveShift(shift: RosterShiftType) {
    const action = shift.archived ? 'استعادة الوردية' : 'أرشفة الوردية';
    if (!await confirmDialog({ title: action, message: action + ' «' + shift.label + '» في «' + contextName + '»؟', confirmLabel: action, danger: !shift.archived })) return;
    await perform(() => apiService.saveRosterPlan({ ...shift, archived: !shift.archived }), shift.id, shift.archived ? 'استُعيدت الوردية' : 'أُرشفت الوردية');
  }
  return <section className="min-w-0 space-y-3" aria-labelledby="recurring-roster-heading">
    <div className={rosterPanel + ' space-y-3'}>
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div><h2 id="recurring-roster-heading" className="text-lg font-bold">إعدادات الدوام المتكرر</h2>
          <p className="mt-1 text-sm text-slate-600">{departmentName}</p></div>
        <label className={rosterLabel + ' min-w-36'}>محطة الخطة<select className={rosterInput} value={stationId} disabled={busy || Boolean(selected || shiftDraft)} onChange={event => {
          const id = event.target.value; if (onStationChange) onStationChange(id); else setStationChoice(id); setError('');
        }}>{stations.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>
      </header>
      <FilterTabs<Tab> label="إعدادات الدوام" active={tab} tabs={[...TABS]} onChange={next => { setTab(next); setError(''); }} />
    </div>

    <div hidden={tab !== 'plans'} className="space-y-3">
      <div className={rosterPanel + ' space-y-2'}>
        <header className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="font-bold">خطط {contextName}</h3>
          <button type="button" className={rosterButton} disabled={busy || Boolean(selected)} onClick={() => startPlan()}><Plus size={16} aria-hidden="true" />خطة جديدة</button>
        </header>
        {!plans.length && <p className="text-sm text-slate-600">لم تُضبط خطط للقسم في هذه المحطة.</p>}
        <ul className="divide-y divide-slate-200">{plans.map(plan => <li key={plan.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
          <div className="min-w-0 break-words">
            <strong>{plan.employeeId ? 'استثناء · ' + subject(plan) : 'خطة القسم'}</strong>
            <p className="text-sm text-slate-600">{arabicDate(plan.startsOn)}{plan.endsOn ? ' – ' + arabicDate(plan.endsOn) : ' · بلا نهاية محددة'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            {plan.startsOn > today && <button type="button" className={rosterButton} disabled={busy || Boolean(selected)} onClick={() => startPlan(plan, true)}>تعديل الخطة</button>}
            <button type="button" className={rosterButton} disabled={busy || Boolean(selected)} onClick={() => startPlan(plan)}>تعديل من تاريخ</button>
            {plan.startsOn > today && <button type="button" className={rosterButton + ' text-rose-700'} disabled={busy || Boolean(selected)} onClick={async () => {
              if (!await confirmDialog({ title: 'حذف خطة مستقبلية', message: 'حذف خطة «' + subject(plan) + '» التي تبدأ في ' + arabicDate(plan.startsOn) + '؟', confirmLabel: 'حذف الخطة', danger: true })) return;
              await perform(() => apiService.removeRosterPlan(plan.id), plan.id, 'حُذفت خطة الدوام المستقبلية');
            }}>حذف الخطة</button>}
          </div>
        </li>)}</ul>
      </div>
      {selected && <RosterPlanEditor key={selected.value.id} original={selected.value} employees={employees} shifts={shifts} minDate={minDate}
        mode={selected.mode} busy={busy} onSave={plan => void savePlan(plan)} onClose={() => { setSelected(null); setError(''); }} />}
    </div>
    <div hidden={tab !== 'shifts'} className={rosterPanel + ' space-y-3'}>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-bold">ساعات الورديات</h3>
        <button type="button" className={rosterButton} disabled={busy || Boolean(shiftDraft)} onClick={() => {
          setError('');
          setShiftDraft({ kind: 'shift', id: newId('roster-shift'), label: '', start: SHIFTS[0].start, end: SHIFTS[0].end, departmentId, stationId });
        }}><Plus size={16} aria-hidden="true" />وردية جديدة</button>
      </header>
      {!shifts.length && <p className="text-sm text-slate-600">عرّف أوقات ورديات القسم لتستخدمها في الخطط.</p>}
      <ul className="divide-y divide-slate-200">{shifts.map(shift => <li key={shift.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
        <div className="min-w-0 break-words"><strong>{shift.label}</strong> · <bdi className="tabular-nums">{shift.start} – {shift.end}</bdi>
          <span className="ms-2 text-xs text-slate-600">{[ROSTER_SHIFT_CATEGORIES[shift.category ?? 'standard'], rosterEndNote(shift.start, shift.end), shift.archived && 'مؤرشفة'].filter(Boolean).join(' · ')}</span>
        </div>
        <div className="flex flex-wrap gap-2">
          {!shift.archived && <button type="button" className={rosterButton} disabled={busy || Boolean(shiftDraft)} onClick={() => { setError(''); setShiftDraft(shift); }}>تعديل الساعات</button>}
          <button type="button" className={rosterButton} disabled={busy || Boolean(shiftDraft)} onClick={() => void archiveShift(shift)}>{shift.archived ? 'استعادة' : 'أرشفة'}</button>
        </div>
      </li>)}</ul>
      {shiftDraft && <form className="space-y-3 border-t border-slate-200 pt-3" onSubmit={event => { event.preventDefault(); void changeShift(shiftDraft); }}>
        <fieldset disabled={busy} className="grid min-w-0 gap-2 sm:grid-cols-3">
          <label className={rosterLabel}>نوع الوردية<select className={rosterInput} value={shiftDraft.category ?? 'standard'} onChange={event => setShiftDraft({ ...shiftDraft, category: event.target.value as RosterShiftCategory })}>{Object.entries(ROSTER_SHIFT_CATEGORIES).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
          <label className={rosterLabel}>اسم الوردية<input className={rosterInput} required maxLength={80} value={shiftDraft.label} onChange={event => setShiftDraft({ ...shiftDraft, label: event.target.value })} /></label>
          <label className={rosterLabel}>وقت البداية<input className={rosterInput} dir="ltr" type="time" required value={shiftDraft.start} onChange={event => setShiftDraft({ ...shiftDraft, start: event.target.value })} /></label>
          <label className={rosterLabel}>وقت النهاية<input className={rosterInput} dir="ltr" type="time" required value={shiftDraft.end} onChange={event => setShiftDraft({ ...shiftDraft, end: event.target.value })} /></label>
        </fieldset>
        {shiftDraft.end < shiftDraft.start && <p className="text-sm text-slate-600">تنتهي الوردية في اليوم التالي.</p>}
        <div className="flex flex-wrap gap-2">
          <button className={rosterPrimary} disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ ساعات الوردية'}</button>
          <button type="button" className={rosterButton} disabled={busy} onClick={() => { setShiftDraft(null); setError(''); }}>إلغاء</button>
        </div>
      </form>}
    </div>
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
  </section>;
}
