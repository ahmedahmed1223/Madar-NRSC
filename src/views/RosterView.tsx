import { UserNameSelect } from '../components/common/UserNameSelect';
import { ChangingCount } from '../components/common/ChangingCount';
import { GregorianDateField } from '../components/common/GregorianDateReadback';
import { LeaveBadge, RosterLeavePanel, useRosterLeaves, useRosterAvailability } from '../components/roster/RosterLeavePanel';
import { leaveOverlapsShift, leaveActiveAt, type LeaveOffer } from '../shared/rosterLeaves';
import { confirmUnsavedDiscard } from '../hooks/useUnsavedChangesGuard';
import { useOnlineStatus } from '../hooks/useOnlineStatus';
import { shiftDates } from '../shared/settingsImpact';
import { createDepartmentLabeler } from '../services/departmentLabels';
import { confirmDialog } from '../services/dialogs';
import React, { useEffect, useMemo, useState } from 'react';
import { CalendarClock, ChevronLeft, ChevronRight, Copy, Crown, Plus, UserCheck, X } from 'lucide-react';
import type { User } from '../types';
import { apiService } from '../services/api';
import { exportDocument } from '../services/documents/exportDoc';
import { confirmSaved } from '../services/confirmSave';
import { RbacService } from '../services/rbacService';
import { departmentsOf, departmentIdOf, departmentName, departmentStationIds } from '../shared/departments';
import { onDutyAt, SHIFTS, ShiftId, RosterEntry, shiftAtClock, rosterEntryId, rosterEntryWindow } from '../shared/roster';
import { addDaysIso, arabicDate, stationTimeZone } from '../shared/dates';
import { FilterTabs } from '../components/common/FilterTabs';
import { ShiftHandovers } from '../components/roster/ShiftHandovers';
import { hasStationScopeRestriction, stationsOf, stationScope, stationGroupsOf } from '../shared/stations';
import { RosterCenterPanel } from '../components/roster/RosterCenterPanel';
import { RosterPlanningPanel } from '../components/roster/RosterPlanningPanel';
import { ShiftGapPanel } from '../components/roster/ShiftGapPanel';
import { stationWall } from '../shared/stationTime';
import { rosterScope } from '../shared/rosterScope';
import { useLiveData } from '../hooks/useLiveData';
import { useUiStyle } from '../hooks/useUiStyle';
import { ENTITY_ID_PATTERN } from '../shared/collections';

interface RosterViewProps {
  users: User[];
  currentUser: User;
  onNavigate: (url: string) => void;
  focusId?: string | null;
}

const DAY_NAMES = ['الأحد', 'الاثنين', 'الثلاثاء', 'الأربعاء', 'الخميس', 'الجمعة', 'السبت'];

const addDays = addDaysIso;

function jumpToRosterSection(id: string) {
  const section = document.getElementById(id);
  if (!section) return;
  if (section instanceof HTMLDetailsElement) section.open = true;
  section.focus({ preventScroll: true });
  section.scrollIntoView({ block: 'start', inline: 'nearest' });
}

function getShiftTimes(entry: RosterEntry) {
  const standard = SHIFTS.find(shift => shift.id === entry.shift);
  return { name: entry.shiftLabel || standard?.name || entry.shift, start: entry.startTime || standard?.start || '', end: entry.endTime || standard?.end || '' };
}

/** «الخميس 19/11» for a YYYY-MM-DD day. */
const dayLabel = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number);
  return `${DAY_NAMES[new Date(y, m - 1, d).getDay()]} ${d}/${m}`;
};

/** Weeks start on Saturday. */
const weekStartOf = (date: string) => {
  const [y, m, d] = date.split('-').map(Number);
  const day = new Date(y, m - 1, d).getDay();
  return addDays(date, -((day + 1) % 7));
};

/** Who is on duty in each department, per day and shift. */
export const RosterView: React.FC<RosterViewProps> = ({ users, currentUser, onNavigate, focusId }) => {
  const { isClassic } = useUiStyle();
  const exactId = focusId?.startsWith('handover/') ? focusId.slice('handover/'.length) : undefined;
  const handoverId = exactId && ENTITY_ID_PATTERN.test(exactId) ? exactId : undefined;
  const focusHandover = focusId === 'handover' || !!handoverId;
  const [tab, setTab] = useState<'roster' | 'handover' | 'center'>(() => focusHandover || new URLSearchParams(window.location.search).get('tab') === 'handover' ? 'handover' : 'roster');
  useEffect(() => { setTab(focusHandover || new URLSearchParams(window.location.search).get('tab') === 'handover' ? 'handover' : 'roster'); }, [focusId, focusHandover]);
  const [centerDirty, setCenterDirty] = useState(false);
  const changeTab = async (next: 'roster' | 'handover' | 'center') => {
    if (next === tab || (tab === 'center' && !await confirmUnsavedDiscard(centerDirty))) return;
    setTab(next);
    if (next !== 'center') onNavigate(next === 'handover' ? '/roster/handover' : '/roster');
  };
  useLiveData(['settings', 'roles', 'roster', 'rosterPlans']);
  const settings = apiService.getSettings();
  const departments = departmentsOf(settings).filter(department => !department.archived);
  const can = (permission: string) => RbacService.hasPermission(currentUser, permission);
  const scope = rosterScope(currentUser, can, settings);
  const managed = departments.filter(item => scope.canManageDepartment(item.id));
  const visibleDepartments = managed.length ? managed : departments;
  const zone = stationTimeZone(settings.defaultTimezone) ?? 'UTC';
  const initialToday = stationWall(Date.now(), zone).date;
  const [period, setPeriod] = useState<'day' | 'week' | 'month'>('week');
  const [employeeId, setEmployeeId] = useState('');
  const [month, setMonth] = useState(initialToday.slice(0, 7));
  const [rosterDate, setRosterDate] = useState(initialToday);
  const labelDepartment = createDepartmentLabeler();
  const [planning, setPlanning] = useState(false);
  const [planningStationChoice, setPlanningStationChoice] = useState(currentUser.stationId ?? '');
  const [weekStart, setWeekStart] = useState(() => weekStartOf(initialToday));
  const [dayIndex, setDayIndex] = useState<number | null>(null);
  const [selectedDepartment, setSelectedDepartment] = useState<string>(() => departmentIdOf(currentUser, departments));
  const departmentId = visibleDepartments.some(item => item.id === selectedDepartment) ? selectedDepartment : visibleDepartments[0]?.id;
  const setDepartmentId = async (id: string) => {
    if (customSaving || id === departmentId) return;
    if (custom && !await confirmUnsavedDiscard(true, {
      message: 'لديك مناوبة لم تُحفظ. هل تريد تجاهل تعديلاتك والانتقال إلى قسم آخر؟',
    })) return;
    setSelectedDepartment(id);
    setEmployeeId('');
    setAdding(null); setCustom(undefined);
  };
  const canManage = !!departmentId && scope.canManageDepartment(departmentId);
  const [adding, setAdding] = useState<string | null>(null);
  const [customSaving, setCustomSaving] = useState(false);
  const [custom, setCustom] = useState<{userId:string; date:string; label:string; start:string; end:string; fromOffer?: boolean}>();
  const [showEmptyDepts, setShowEmptyDepts] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);

  const run = (fn: () => void, ok?: string) => {
    try {
      fn();
      if (ok) setMessage({ ok: true, text: ok });
    } catch (err: any) {
      setMessage({ ok: false, text: err?.message || 'تعذر حفظ التعديل' });
    }
  };

  const days = useMemo(() => Array.from({ length: 7 }, (_, i) => addDays(weekStart, i)), [weekStart]);
  const today = stationWall(now, zone).date;
  const selectedDay = days[dayIndex ?? Math.max(0, days.indexOf(today))];
  const monthBegin = month + '-01';
  const monthLength = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5, 7)), 0)).getUTCDate();
  const rangeStart = period === 'day' ? rosterDate : period === 'month' ? monthBegin : days[0];
  const rangeEnd = period === 'day' ? rosterDate : period === 'month' ? addDays(monthBegin, monthLength - 1) : days[6];
  const entries = apiService.getRoster(rangeStart, rangeEnd);
  const { isOnline } = useOnlineStatus();
  const leaveQuery = useRosterLeaves(currentUser.id, rangeStart, rangeEnd, departmentId, canManage && !!departmentId && isOnline);
  const availability = useRosterAvailability(currentUser.id, rangeStart, addDays(rangeEnd,1), isOnline);
  const liveAvailability = useRosterAvailability(currentUser.id, addDays(today,-1), addDays(today,3), isOnline);
  const refreshAvailability = () => { availability.refresh(); liveAvailability.refresh(); };
  const hasApprovedLeave = (entry: RosterEntry) => availability.rows.some(row => row.userId === entry.userId && leaveOverlapsShift(row, entry));
  const liveEntries = apiService.getRoster(addDays(today, -1), addDays(today, 1));
  const changeWeek = (start: string) => {
    setWeekStart(start);
    setDayIndex(null);
    setAdding(null);
  };
  const selectable = users.filter(user => departmentId && (!employeeId || user.id === employeeId) && scope.canManageMember(departmentId, user));
  const members = selectable.filter(user => departmentIdOf(user, departments) === departmentId);
  const others = selectable.filter(user => departmentIdOf(user, departments) !== departmentId);
  const memberById = new Map(users.map(user => [user.id, user]));
  const manageableEntry = (entry: RosterEntry, adding = true) =>
    scope.canManageMember(entry.departmentId, memberById.get(entry.userId), adding);
  const eligibleEntries = managed.length ? entries.filter(entry => manageableEntry(entry, false)) : entries;
  const visibleNow = managed.length ? liveEntries.filter(entry => manageableEntry(entry, false)) : liveEntries;
  const plannedNow = onDutyAt(visibleNow, now, undefined, zone);
  const onDutyNow = plannedNow.filter(entry=>!liveAvailability.rows.some(leave=>leave.userId===entry.userId && leaveActiveAt(leave,now,zone)));
  const liveConfirmed = liveAvailability.verified && plannedNow.every(entry=>liveAvailability.userIds.includes(entry.userId));
  const department = departments.find(item => item.id === departmentId);
  const stationList = stationsOf(settings);
  const stationNameFor = (entry: RosterEntry) => stationList.find(station => station.id === (entry.stationId ?? memberById.get(entry.userId)?.stationId))?.name;
  const stationIds = stationScope(stationList, currentUser, stationGroupsOf(settings));
  const departmentStations = department ? departmentStationIds(department, departments) : undefined;
  // Match the server's station-binding ceiling even for an account with settings access.
  // A restricted station manager may never broaden their explicitly assigned station scope.
  const unrestrictedPlanning = !hasStationScopeRestriction(currentUser) && (currentUser.role === 'SUPER_ADMIN' || can('system.settings'));
  const planningStations = stationList.filter(station => (!departmentStations || departmentStations.includes(station.id)) &&
    (unrestrictedPlanning || stationIds.has(station.id)));
  const planningStationId = planningStations.find(item => item.id === planningStationChoice)?.id
    ?? planningStations.find(item => item.id === currentUser.stationId)?.id ?? planningStations[0]?.id;
  const selectPlanningStation = (id: string) => { if (planningStations.some(item => item.id === id)) setPlanningStationChoice(id); };
  const planningUsers = users.filter(user => departmentId && departmentIdOf(user, departments) === departmentId && scope.canManageMember(departmentId, user));
  const employeeOptions = [...new Map([
    ...users.filter(user => departmentId && departmentIdOf(user, departments) === departmentId &&
      scope.canManageMember(departmentId, user)).map(user => [user.id, user.fullName] as const),
    ...eligibleEntries.filter(entry => entry.departmentId === departmentId)
      .map(entry => [entry.userId, memberById.get(entry.userId)?.fullName || entry.userName] as const),
  ]).entries()]
    .sort((a, b) => a[1].localeCompare(b[1], 'ar'));
  const monthEntries = eligibleEntries.filter(entry => entry.departmentId === departmentId &&
    entry.date.startsWith(month + '-') && (!employeeId || entry.userId === employeeId))
    .sort((a, b) => a.date.localeCompare(b.date) || getShiftTimes(a).start.localeCompare(getShiftTimes(b).start));

  const cell = (date: string, shift: ShiftId) =>
    eligibleEntries.filter((e) => e.date === date && e.shift === shift && e.departmentId === departmentId && (!employeeId || e.userId === employeeId));

  const renderShiftEntries = (date: string, s: (typeof SHIFTS)[number], view: 'day' | 'week') => {
    const list = cell(date, s.id);
    const selectableMembers = members.filter(user => !entries.some(entry => !entry.generatedFrom && entry.date === date && entry.shift === s.id && entry.departmentId === departmentId && entry.userId === user.id));
    const selectableOthers = others.filter(user => !entries.some(entry => !entry.generatedFrom && entry.date === date && entry.shift === s.id && entry.departmentId === departmentId && entry.userId === user.id));
    const key = `${view}|${date}|${s.id}`;
    return (
      <div className="flex flex-col gap-1">
        {list.map((e) => e.generatedFrom ? <div key={e.id} className="min-w-0 rounded-lg border border-blue-200 bg-blue-50 px-2 py-1 text-blue-950">
          <span className="block break-words font-semibold">{e.userName}</span>{hasApprovedLeave(e) && <LeaveBadge />}
          <small className="block break-words">{shiftDates(e, zone)}</small>
          <span className="block break-words text-xs">{getShiftTimes(e).name} · <bdi dir="ltr" className="tabular-nums">{getShiftTimes(e).start} – {getShiftTimes(e).end}</bdi></span>
          <span className="text-2xs font-semibold">{['خطة متكررة', stationNameFor(e), getShiftTimes(e).end < getShiftTimes(e).start && 'حتى اليوم التالي'].filter(Boolean).join(' · ')}</span>
        </div> : (
          <span
            key={e.id}
            className={`inline-flex flex-wrap items-center justify-between gap-1 px-2 py-1 rounded-lg border ${
              e.isLead ? 'bg-amber-50 border-amber-200 text-amber-900 font-bold' : 'bg-slate-50 border-slate-200 text-slate-700'
            }`}
          >
            <button
              type="button"
              disabled={!manageableEntry(e)}
              aria-pressed={manageableEntry(e) ? e.isLead === true : undefined}
              onClick={() => run(() => apiService.updateRosterEntry(e.id, { isLead: !e.isLead }))}
              title={manageableEntry(e) ? (e.isLead ? 'إلغاء تعيينه مسؤول الوردية' : 'تعيينه مسؤول الوردية') : undefined}
              className="inline-flex items-center gap-1 min-w-0 max-lg:min-h-11 truncate disabled:cursor-default"
            >
              {e.isLead && <Crown className="w-3 h-3 text-amber-500 shrink-0" />}
              <span className="truncate">{e.userName}</span>
            </button>
            <small className="order-last break-words empty:hidden">{shiftDates(e, zone)}{e.startTime && <> · {getShiftTimes(e).name} <bdi dir="ltr">{getShiftTimes(e).start} – {getShiftTimes(e).end}</bdi>{getShiftTimes(e).end < getShiftTimes(e).start && ' · حتى اليوم التالي'}</>}</small>{hasApprovedLeave(e) && <LeaveBadge />}
            {manageableEntry(e, false) && (
              <button
                type="button"
                onClick={async () => {
                  if (!await confirmDialog({ title: 'إزالة مناوبة يدوية', message: 'إزالة مناوبة «' + e.userName + '» يوم ' + arabicDate(e.date) + '؟', confirmLabel: 'إزالة المناوبة', danger: true })) return;
                  run(() => apiService.removeRosterEntry(e.id));
                  await confirmSaved('roster', e.id, 'أُزيلت المناوبة اليدوية');
                }}
                aria-label={`إزالة ${e.userName} من الوردية`}
                className="max-lg:min-h-11 max-lg:min-w-11 inline-flex items-center justify-center p-1 rounded text-slate-500 hover:text-rose-600 hover:bg-white"
              >
                <X className="w-3 h-3" />
              </button>
            )}
          </span>
        ))}
        {canManage && (selectableMembers.length > 0 || selectableOthers.length > 0) &&
          (adding === key ? (
            <UserNameSelect
              autoFocus
              aria-label="اختر الموظف"
              defaultValue=""
              onExit={() => setAdding(null)}
              onChange={(ev) => {
                const userId = ev.target.value;
                setAdding(null);
                if (userId && departmentId) run(() => apiService.addRosterEntry({ date, departmentId, shift: s.id, userId }));
              }}
              className="w-full min-w-0 max-lg:min-h-11 text-xs px-2 py-1 border border-slate-300 rounded-lg bg-white"
            >
              <option value="" disabled>
                اختر…
              </option>
              <optgroup label={departmentName(departmentId, departments)}>
                {selectableMembers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName}
                  </option>
                ))}
              </optgroup>
              {selectableOthers.length > 0 && <optgroup label="أقسام أخرى">
                {selectableOthers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.fullName} — {departmentName(departmentIdOf(u, departments), departments)}
                  </option>
                ))}
              </optgroup>}
            </UserNameSelect>
          ) : (
            <button
              type="button"
              onClick={() => setAdding(key)}
              aria-label={`إضافة مناوب ${s.name} يوم ${dayLabel(date)}`}
              className="inline-flex items-center justify-center gap-1 min-h-11 lg:min-h-7 px-2 py-1 rounded-lg border border-dashed border-slate-300 text-slate-500 hover:text-blue-600 hover:border-blue-300"
            >
              <Plus className="w-3 h-3" aria-hidden="true" />
              <span className="lg:hidden">إضافة مناوب</span>
            </button>
          ))}
        {list.length === 0 && !adding && <p className="text-slate-600 lg:text-center">{view === 'day' ? 'لا مناوبين في هذه الوردية.' : '—'}</p>}
      </div>
    );
  };

  const weekLabel = `${days[0]} — ${days[6]}`;
  const printRoster = () => {
    const dates = period === 'week' ? days : period === 'day' ? [rosterDate] :
      Array.from({ length: monthLength }, (_, index) => addDays(monthBegin, index));
    const heading = [departmentName(departmentId, departments), employeeOptions.find(([id]) => id === employeeId)?.[1],
      period === 'day' ? arabicDate(rosterDate) : arabicDate(rangeStart) + ' – ' + arabicDate(rangeEnd), zone].filter(Boolean).join(' · ');
    void exportDocument({
      title: 'جدول الدوام', subtitle: heading, fileName: 'جدول الدوام', orientation: 'landscape',
      blocks: [{
        t: 'table', head: ['التاريخ', ...SHIFTS.map(shift => shift.name + ' (' + shift.start + ' – ' + shift.end + ')')],
        rows: dates.map(date => ({
          cells: [dayLabel(date), ...SHIFTS.map(shift =>
            cell(date, shift.id).map(entry => {
              const times = getShiftTimes(entry);
              return [entry.userName, entry.isLead && 'مسؤول الوردية', stationNameFor(entry),
                (entry.generatedFrom || entry.startTime) && (times.name + ' ' + times.start + ' – ' + times.end), hasApprovedLeave(entry) && 'إجازة معتمدة',
                times.end < times.start && 'حتى اليوم التالي', shiftDates(entry, zone)].filter(Boolean).join(' · ');
            }).join('\n') || '—')],
        })),
      }],
    }, 'print');
  };

  const rosterTabs: { id: 'roster' | 'handover' | 'center'; label: string }[] = [{ id: 'roster', label: 'جدول الدوام' }, ...(canManage && planningStations.length ? [{ id: 'center', label: 'مركز الدوام' } as const] : []), { id: 'handover', label: 'تسليم الوردية' }];
  if (tab === 'center' && department && canManage && planningStations.length) {
    return <div className="min-w-0 space-y-4">
      <FilterTabs label="عرض جدول الدوام" active={tab} onChange={changeTab} tabs={[...rosterTabs]} />
      <label className="grid min-w-0 max-w-md gap-1 text-sm font-semibold">القسم<select className="min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3" value={departmentId ?? ''} onChange={async event => { const id = event.target.value; if (await confirmUnsavedDiscard(centerDirty)) setDepartmentId(id); }}>{managed.map(item => <option key={item.id} value={item.id}>{labelDepartment(item)}</option>)}</select></label>
      <RosterCenterPanel key={department.id} departmentId={department.id} departmentName={labelDepartment(department)} stations={planningStations} preferredStationId={planningStationId} onStationChange={selectPlanningStation} zone={zone} viewerId={currentUser.id} onDirtyChange={setCenterDirty} onOpenRecurring={() => { setTab('roster'); setPlanning(true); }} />
    </div>;
  }

  if (tab === 'handover') {
    return (
      <div className="space-y-4">
        <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
          <CalendarClock className="w-5 h-5 text-blue-600" />
          جدول الدوام وتسليم الوردية
        </h1>
        <FilterTabs<'roster' | 'handover' | 'center'> label="عرض جدول الدوام" active={tab} onChange={changeTab} tabs={[...rosterTabs]} />
        <ShiftHandovers currentUser={currentUser} onNavigate={onNavigate} focusId={handoverId} />
      </div>
    );
  }

  const deptStatus = visibleDepartments.map(dept => ({ dept, people: onDutyNow.filter(entry => entry.departmentId === dept.id) }));
  const activeDepts = deptStatus.filter(item => item.people.length > 0);
  const emptyDepts = deptStatus.filter(item => item.people.length === 0);
  const selectCls = isClassic
    ? 'min-h-11 rounded-lg border border-slate-300 bg-white px-3'
    : 'min-h-11 rounded-lg border border-slate-300 bg-white ps-3 pe-8';
  const filterSelectCls = `${selectCls} min-w-0 w-full truncate`;
  const pendingLeaves = leaveQuery.enabled && !leaveQuery.loading && !leaveQuery.error
    ? leaveQuery.rows.filter(row => row.status === 'PENDING' || row.cancellation?.status === 'PENDING').length
    : undefined;
  const canViewGaps = canManage || ['ADMIN', 'SUPER_ADMIN', 'MAIN_STATION_MANAGER', 'STATION_MANAGER', 'GENERAL_MANAGER'].includes(currentUser.role);
  const departmentDuty = new Set(onDutyNow.filter(entry => entry.departmentId === departmentId).map(entry => entry.userId)).size;
  const displayedCount = eligibleEntries.filter(entry => entry.departmentId === departmentId && (!employeeId || entry.userId === employeeId)).length;
  const jumpButton = 'inline-flex min-h-11 min-w-0 items-center justify-center gap-1.5 rounded-lg px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50';
  const prepareCover = async (offer: LeaveOffer) => {
    if (!canManage || !departmentId || offer.status !== 'ACCEPTED') return;
    if (customSaving || planning || !scope.canManageMember(departmentId, memberById.get(offer.userId))) {
      setMessage({ ok: false, text: customSaving ? 'انتظر حفظ المناوبة الحالية.' : planning
        ? 'أغلق إعداد الدوام المتكرر قبل تجهيز مناوبة البديل.'
        : 'لا يمكنك إسناد مناوبة لهذا البديل في القسم المحدد.' });
      requestAnimationFrame(() => jumpToRosterSection('roster-message'));
      return;
    }
    if (custom && !await confirmUnsavedDiscard(true, {
      title: 'استبدال المناوبة قيد التحرير', message: 'هل تريد تجاهل التعديلات الحالية وتجهيز مناوبة البديل؟',
      confirmLabel: 'تجهيز مناوبة البديل',
    })) return;
    if (employeeId && employeeId !== offer.userId) setEmployeeId('');
    const { userId, date, label, start, end } = offer;
    setMessage(null);
    setCustom({ userId, date, label, start, end, fromOffer: true });
    requestAnimationFrame(() => jumpToRosterSection('roster-custom'));
  };

  return (
    <div data-midone-workspace="roster" className="min-w-0 space-y-3">
      <FilterTabs<'roster' | 'handover' | 'center'> label="عرض جدول الدوام" active={tab === 'center' ? 'roster' : tab} onChange={changeTab} tabs={[...rosterTabs]} />
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
        <div className="min-w-0 grow">
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CalendarClock className="w-5 h-5 text-blue-600" />
            جدول الدوام
          </h1>
          <p className="text-xs text-slate-600">توقيت المحطة <bdi>{zone}</bdi></p>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 max-sm:[&>button]:grow">
          <button type="button" onClick={printRoster} className="no-print min-h-11 rounded-xl border border-slate-300 bg-white px-2 text-xs font-bold text-slate-700 whitespace-nowrap hover:bg-slate-50">
            طباعة الجدول
          </button>
          {canManage && planningStations.length > 0 && <button type="button" className={isClassic
            ? 'min-h-11 self-start rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold hover:bg-slate-50'
            : 'min-h-11 self-start whitespace-nowrap rounded-xl border border-slate-200/90 bg-white px-2 text-xs font-bold text-slate-700 shadow-2xs hover:bg-slate-50'}
            aria-expanded={planning} aria-controls={planning ? 'roster-planning' : undefined} onClick={() => setPlanning(!planning)}>
            {planning ? 'إغلاق إعداد الدوام' : 'إعداد الدوام المتكرر'}
          </button>}
        </div>
      </div>
      <div data-midone-roster-filter className="midone-panel grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(6rem,0.55fr)] items-end gap-2 rounded-xl border border-slate-200 bg-white px-3 py-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_minmax(7rem,0.6fr)]">
        <label className="col-span-full grid min-w-0 gap-1 text-sm font-semibold sm:col-span-1">القسم
          <select className={filterSelectCls} value={departmentId ?? ''} disabled={planning || customSaving} onChange={event => setDepartmentId(event.target.value)}>
            {visibleDepartments.map(department => <option key={department.id} value={department.id}>{labelDepartment(department)}</option>)}
          </select>
        </label>
        <span className="grid min-w-0 gap-1 text-sm font-semibold">
          <UserNameSelect caption="الموظف" className={filterSelectCls} value={employeeId} disabled={!!custom} onChange={event => setEmployeeId(event.target.value)}>
            <option value="">جميع موظفي القسم</option>
            {employeeOptions.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </UserNameSelect>
        </span>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">الفترة
          <select className={filterSelectCls} value={period} onChange={event => {
            const next = event.target.value;
            if (next === 'day' || next === 'week' || next === 'month') setPeriod(next);
            setAdding(null);
          }}>
            <option value="day">يوم</option><option value="week">أسبوع</option><option value="month">شهر</option>
          </select>
        </label>
        {period === 'week' && <div role="group" aria-label="أسبوع المناوبات" className="col-span-full grid min-w-0 grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-1.5 border-t border-slate-200 pt-2 lg:grid-cols-[auto_minmax(0,1fr)_auto_auto]">
          <button type="button" onClick={() => changeWeek(addDays(weekStart, -7))} className={`w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-xl border bg-white hover:bg-slate-50 ${isClassic ? 'border-slate-200' : 'border-slate-200/90 shadow-2xs'}`} aria-label="الأسبوع السابق">
            <ChevronRight className="w-4 h-4" />
          </button>
          <span className="min-w-0" aria-live="polite" aria-atomic="true">
            <ChangingCount value={weekLabel} className="grid justify-items-center sm:flex sm:flex-wrap sm:justify-center sm:items-center sm:gap-1.5 text-xs font-bold text-slate-700 tabular-nums">
            <time dateTime={days[0]}>{arabicDate(days[0])}</time>
            <span className="sr-only">إلى</span>
            <span className="hidden sm:inline" aria-hidden="true">–</span>
            <time dateTime={days[6]}>{arabicDate(days[6])}</time>
            </ChangingCount>
          </span>
          <button type="button" onClick={() => changeWeek(addDays(weekStart, 7))} className={`w-11 h-11 sm:w-9 sm:h-9 inline-flex items-center justify-center rounded-xl border bg-white hover:bg-slate-50 ${isClassic ? 'border-slate-200' : 'border-slate-200/90 shadow-2xs'}`} aria-label="الأسبوع التالي">
            <ChevronLeft className="w-4 h-4" />
          </button>
          <div className="col-span-full flex flex-wrap items-center gap-2 lg:col-span-1 [&>button]:grow [&>button]:justify-center">
            <button type="button" onClick={() => changeWeek(weekStartOf(today))} className={`min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border bg-white hover:bg-slate-50 text-xs font-bold whitespace-nowrap ${isClassic ? 'border-slate-200' : 'border-slate-200/90 shadow-2xs'}`}>
              هذا الأسبوع
            </button>
            {canManage && (
              <button
                type="button"
                onClick={async () => {
                  const plan = apiService.previewRosterWeek(weekStart, departmentId);
                  if (!(await confirmDialog(['نسخ مناوبات ' + departmentName(departmentId, departments) + ' إلى الأسبوع الذي يبدأ في ' + arabicDate(addDays(weekStart, 7)) + '؟', 'للنسخ ' + plan.copies.length,
                    'مستثناة ' + plan.skipped.length, ...plan.skipped, ...plan.gaps].join('\n')))) return;
                  run(() => {
                    const count = apiService.copyRosterWeek(weekStart, departmentId, plan);
                    setMessage({ ok: true, text: count ? 'أُضيفت المناوبات للنسخ والمزامنة.' : 'لا توجد مناوبات جديدة للنسخ' });
                  });
                }}
                className="inline-flex items-center gap-1.5 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-blue-800 text-xs font-bold whitespace-nowrap"
              >
                <Copy className="w-3.5 h-3.5" />
                نسخ للأسبوع التالي
              </button>
            )}
          </div>
        </div>}
        <nav aria-label="أقسام جدول الدوام" className="col-span-full flex min-w-0 flex-wrap items-center gap-x-1 border-t border-slate-200 pt-1 max-sm:[&>button]:grow">
          <button type="button" className={jumpButton} onClick={() => jumpToRosterSection('roster-schedule')}>
            الجدول <span className="tabular-nums">({displayedCount}<span className="sr-only"> مناوبة في الفترة</span>)</span>
          </button>
          {canManage && <button type="button" className={jumpButton} onClick={() => jumpToRosterSection('roster-requests')}>
            طلبات الإجازة
            {pendingLeaves !== undefined && <span className={pendingLeaves ? 'rounded-md bg-amber-100 px-1.5 py-0.5 text-amber-950' : 'text-slate-600'}>{pendingLeaves}<span className="sr-only"> بانتظار المراجعة</span></span>}
          </button>}
          {canViewGaps && <button type="button" className={jumpButton} onClick={() => jumpToRosterSection('roster-gaps')}>تغطية الغد</button>}
          <button type="button" className={jumpButton + ' sm:ms-auto'} onClick={() => jumpToRosterSection('roster-duty')}>
            <UserCheck size={16} aria-hidden="true" /> مناوبو القسم الآن {liveConfirmed ? '' : 'حسب الجدول'} ({departmentDuty})
          </button>
        </nav>
      </div>

      {message && (
        <div id="roster-message" tabIndex={-1} role="status" className={`p-3 rounded-xl text-xs font-bold flex justify-between ${message.ok ? 'bg-emerald-50 text-emerald-800 border border-emerald-200' : 'bg-rose-50 text-rose-700 border border-rose-200'}`}>
          <span>{message.text}</span>
          <button type="button" onClick={() => setMessage(null)} aria-label="إغلاق" className="-m-1 p-1 rounded-lg hover:bg-white/60">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}
      {planning && department && <div id="roster-planning">
        <RosterPlanningPanel key={department.id} departmentId={department.id} departmentName={labelDepartment(department)} today={today}
          stations={planningStations} preferredStationId={planningStationId} onStationChange={selectPlanningStation} users={planningUsers} />
      </div>}
      <div id="roster-schedule" tabIndex={-1} className="min-w-0 space-y-2">
        {(period === 'day' || period === 'week') && <section aria-label="مناوبات اليوم المختار" className={period === 'week' ? 'lg:hidden space-y-3' : 'space-y-3'}>
          {period === 'day' ? (
            <label className="grid max-w-xs gap-1 text-sm font-semibold">يوم المناوبة
              <GregorianDateField type="date" value={rosterDate} onChange={event => {
                if (event.target.value) setRosterDate(event.target.value);
                setAdding(null);
              }} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3" />
            </label>
          ) : (
            <label className="grid gap-1 text-sm font-semibold">يوم المناوبة
              <select value={selectedDay} onChange={event => {
                setDayIndex(days.indexOf(event.target.value));
                setAdding(null);
              }} className={selectCls}>
                {days.map(date => <option key={date} value={date}>{dayLabel(date)}</option>)}
              </select>
            </label>
          )}
          <div className={isClassic ? 'rounded-xl border border-slate-200 bg-white divide-y divide-slate-200' : 'midone-panel rounded-2xl border border-slate-200/90 bg-white shadow-2xs divide-y divide-slate-200'}>
            {SHIFTS.map((s) => (
              <section key={s.id} aria-label={s.name} className="space-y-2 p-3">
                <h2 className="flex flex-wrap items-baseline justify-between gap-1 text-sm font-semibold text-slate-900">
                  {s.name}
                  <bdi dir="ltr" className="text-xs font-normal tabular-nums text-slate-600">{s.start} – {s.end}</bdi>
                </h2>
                {renderShiftEntries(period === 'day' ? rosterDate : selectedDay, s, 'day')}
              </section>
            ))}
          </div>
        </section>}
        {period === 'month' && <section className={isClassic ? 'grid gap-4 rounded-xl border border-slate-200 bg-white p-4' : 'midone-panel grid gap-4 rounded-2xl border border-slate-200/90 bg-white p-4 shadow-2xs'} aria-label="مناوبات الشهر">
          <label className="grid max-w-xs gap-1 text-sm font-semibold">الشهر
            <input className="min-h-11 rounded-lg border border-slate-300 px-3" type="month" value={month}
              onChange={event => { if (event.target.value) setMonth(event.target.value); }} />
          </label>
          {!monthEntries.length && <p className="text-sm text-slate-600">لا توجد مناوبات لهذا الشهر.</p>}
          <ul className="divide-y divide-slate-200">
            {monthEntries.map(entry => <li key={entry.id} className="flex flex-wrap items-center justify-between gap-2 py-3">
              <span className="min-w-0 break-words">{entry.userName} · {getShiftTimes(entry).name}
                {' · '}<bdi dir="ltr" className="tabular-nums">{getShiftTimes(entry).start} – {getShiftTimes(entry).end}</bdi>
                {hasApprovedLeave(entry) && <LeaveBadge />}{entry.generatedFrom && ' · خطة متكررة'}{stationNameFor(entry) && ' · ' + stationNameFor(entry)}
                {getShiftTimes(entry).end < getShiftTimes(entry).start && ' · حتى اليوم التالي'}</span>
              <button type="button" className="min-h-11 rounded-lg px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50"
                onClick={() => { setRosterDate(entry.date); setPeriod('day'); }}>{arabicDate(entry.date)}</button>
            </li>)}
          </ul>
        </section>}
        {/* Week grid for the department */}
        {period === 'week' && <div role="region" aria-label="جدول الدوام الأسبوعي" tabIndex={0} className={isClassic ? 'hidden lg:block bg-white border border-slate-200 rounded-2xl overflow-x-auto' : 'midone-panel hidden lg:block bg-white border border-slate-200/90 rounded-2xl shadow-2xs overflow-x-auto'}>
          <table className={isClassic ? 'w-full min-w-[860px] text-xs' : 'w-full table-fixed min-w-[760px] text-xs'}>
            <caption className="sr-only">مناوبات {departmentName(departmentId, departments)} للأسبوع {weekLabel}</caption>
            <thead>
              <tr className="bg-slate-50 text-slate-600">
                <th scope="col" className={isClassic ? 'p-3 text-right min-w-32 sticky start-0 z-10 bg-slate-50' : 'w-32 p-2.5 text-right sticky start-0 z-10 bg-slate-50'}>الوردية</th>
                {days.map((d) => {
                  const [y, m, dd] = d.split('-').map(Number);
                  return (
                    <th key={d} scope="col" aria-current={d === today ? 'date' : undefined} className={`${isClassic ? 'p-3' : 'p-2.5'} text-center ${d === today ? 'bg-blue-50 text-blue-800' : ''}`}>
                      <span className="block font-bold">{DAY_NAMES[new Date(y, m - 1, dd).getDay()]}</span>
                      <span className="block tabular-nums text-2xs text-slate-500">{`${Number(d.slice(8))}/${Number(d.slice(5, 7))}`}</span>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {SHIFTS.map((s) => (
                <tr key={s.id} className="border-t border-slate-100 align-top">
                  <th scope="row" className={`${isClassic ? 'p-3' : 'p-2.5'} text-right sticky start-0 z-[1] bg-white`}>
                    <span className="block font-bold text-slate-800">{s.name}</span>
                    <bdi dir="ltr" className="block font-mono text-2xs text-slate-500 whitespace-nowrap">
                      {s.start} – {s.end}
                    </bdi>
                  </th>
                  {days.map((date) => (
                    <td key={date} className={`${isClassic ? 'p-2' : 'p-1.5'} ${date === today ? 'bg-blue-50/40' : ''}`}>
                      {renderShiftEntries(date, s, 'week')}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>}
        {canManage && period !== 'month' && <p className="text-xs text-slate-600">اضغط على اسم المناوب لتعيينه مسؤولاً عن الوردية (يظهر بتاج).</p>}
      </div>

      {canManage && !planning && <section id="roster-custom" tabIndex={-1} aria-label="مناوبة مخصصة" className="midone-panel space-y-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-sm font-bold">مناوبة مخصصة لمرة واحدة</h2><button type="button" className={selectCls} disabled={customSaving} onClick={()=>setCustom(custom?undefined:{userId:employeeId||'',date:period==='day'?rosterDate:period==='week'?selectedDay:monthBegin,label:'',start:'11:30',end:'17:45'})}>{custom?'إلغاء':'إضافة مناوبة مخصصة'}</button></div>
        {custom?.fromOffer && <p role="status" className="text-sm text-blue-800">راجع مناوبة البديل ثم احفظها لإضافتها إلى الجدول.</p>}
        {custom && <form className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-3" onSubmit={async event=>{event.preventDefault(); if(!departmentId || customSaving)return; const row={date:custom.date,departmentId,shift:shiftAtClock(custom.start),userId:custom.userId,startTime:custom.start,endTime:custom.end,shiftLabel:custom.label.trim()};const id=rosterEntryId(row); const existing=apiService.getRoster(addDays(row.date,-1),addDays(row.date,1)); const window=rosterEntryWindow(row,zone); if(existing.some(entry=>entry.userId===row.userId && (entry.id===id || entry.generatedFrom && entry.departmentId===departmentId && entry.date===row.date || (()=>{const other=rosterEntryWindow(entry,zone);return !!window && !!other && other.start<window.end && window.start<other.end;})()))){setMessage({ok:false,text:'تتعارض المناوبة مع جدول الموظف الحالي.'});return;} setCustomSaving(true); try {apiService.addRosterEntry(row); if(await confirmSaved('roster',id,'أضيفت المناوبة المخصصة'))setCustom(undefined); else setMessage({ok:false,text:'لم يؤكد الخادم الحفظ بعد؛ احتُفظ بالمدخلات.'});}catch(err){setMessage({ok:false,text:err instanceof Error?err.message:'تعذر الحفظ'});}finally{setCustomSaving(false);}}}>
          <span className="grid min-w-0 gap-1 text-sm"><UserNameSelect caption="الموظف" required className={filterSelectCls} value={custom.userId} onChange={ev=>setCustom({...custom,userId:ev.target.value})}><option value="">اختر الموظف</option>{selectable.map(user=><option key={user.id} value={user.id}>{user.fullName}</option>)}</UserNameSelect></span>
          <label className="grid min-w-0 gap-1 text-sm">اسم المناوبة<input required maxLength={80} className={filterSelectCls} value={custom.label} onChange={ev=>setCustom({...custom,label:ev.target.value})}/></label>
          <label className="grid min-w-0 gap-1 text-sm">تاريخ المناوبة<GregorianDateField required type="date" className={filterSelectCls} value={custom.date} onChange={ev=>setCustom({...custom,date:ev.target.value})}/></label>
          <label className="grid min-w-0 gap-1 text-sm">البدء<input required type="time" className={filterSelectCls} value={custom.start} onChange={ev=>setCustom({...custom,start:ev.target.value})}/></label>
          <label className="grid min-w-0 gap-1 text-sm">الانتهاء<input required type="time" className={filterSelectCls} value={custom.end} onChange={ev=>setCustom({...custom,end:ev.target.value})}/></label>
          <div className="flex flex-col justify-end gap-1">{custom.end<custom.start && <small>تنتهي في اليوم التالي</small>}<button disabled={customSaving} className="min-h-11 rounded-lg bg-blue-700 px-3 font-semibold text-white disabled:opacity-50" type="submit">{customSaving?'جارٍ الحفظ…':'حفظ المناوبة المخصصة'}</button></div>
        </form>}
      </section>}
      {canManage && <div id="roster-requests" tabIndex={-1}>
        <RosterLeavePanel key={currentUser.id + ':' + departmentId} query={leaveQuery} manager today={today}
          zone={zone} onChanged={refreshAvailability} onPrepareCover={prepareCover} />
      </div>}

      {canViewGaps && <details id="roster-gaps" tabIndex={-1} className="rounded-xl border border-slate-200 bg-white">
        <summary className="min-h-11 cursor-pointer px-3 py-3 text-sm font-semibold text-slate-800">تغطية بث الغد والبدلاء المقترحون</summary>
        <ShiftGapPanel currentUser={currentUser} users={users} roster={liveEntries} availability={liveAvailability} canManage={canManage} canManageDepartment={scope.canManageDepartment} />
      </details>}
      <div id="roster-duty" tabIndex={-1} className="space-y-2">
        {!liveConfirmed && <p className="text-xs text-amber-800">حالة الإجازات غير مؤكدة لبعض المناوبين؛ العدد حسب الجدول المتاح.</p>}
        {/* On duty right now */}
        {isClassic ? (
          <section className="bg-white border border-slate-200 rounded-2xl p-4 space-y-3" aria-label="المناوبون الآن">
            <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
              <UserCheck className="w-4 h-4 text-emerald-700" />
              {liveConfirmed ? 'المناوبون المتاحون الآن' : 'المناوبون الآن حسب الجدول'}
            </h2>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2">
              {visibleDepartments.map((d) => {
                const people = onDutyNow.filter((e) => e.departmentId === d.id);
                const chosen = d.id === departmentId;
                return (
                  <button
                    key={d.id}
                    type="button"
                    aria-pressed={chosen}
                    disabled={planning}
                    title={`عرض مناوبات ${labelDepartment(d)}`}
                    onClick={() => setDepartmentId(d.id)}
                    className={`text-right p-2.5 rounded-xl border text-xs transition-colors ${
                      chosen ? 'border-blue-500 ring-1 ring-blue-500' : people.length ? 'border-emerald-200' : 'border-slate-200'
                    } ${people.length ? 'bg-emerald-50/60 hover:bg-emerald-50' : 'bg-white hover:bg-slate-50'}`}
                  >
                    <span className="font-bold text-slate-800 block">{labelDepartment(d)}</span>
                    <span className={`block mt-0.5 truncate ${people.length ? 'text-emerald-800' : 'text-amber-800'}`}>
                      {people.length ? people.map((p) => p.userName).join('، ') : 'لا يوجد مناوب'}
                    </span>
                  </button>
                );
              })}
            </div>
          </section>
        ) : (
          <section className="midone-panel bg-white border border-slate-200/90 rounded-2xl p-3.5 sm:p-4 shadow-2xs space-y-3" aria-label="المناوبون الآن">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <UserCheck className="w-4 h-4 text-emerald-700" />
                {liveConfirmed ? 'المناوبون المتاحون الآن' : 'المناوبون الآن حسب الجدول'}
              </h2>
              {emptyDepts.length > 0 && (
                <button
                  type="button"
                  aria-expanded={showEmptyDepts}
                  onClick={() => setShowEmptyDepts(previous => !previous)}
                  className="min-h-11 sm:min-h-8 rounded-lg px-2.5 text-xs font-semibold text-slate-600 hover:bg-slate-100 hover:text-slate-900 whitespace-nowrap"
                >
                  {showEmptyDepts ? `إخفاء الأقسام دون مناوبين (${emptyDepts.length})` : `عرض الأقسام دون مناوبين (${emptyDepts.length})`}
                </button>
              )}
            </div>
            {activeDepts.length === 0 ? (
              <p className="text-xs text-slate-600">لا يوجد مناوبون نشطون الآن في النطاق المحدد.</p>
            ) : (
              <div className="flex flex-wrap gap-2">
                {activeDepts.map(({ dept: d, people }) => {
                  const chosen = d.id === departmentId;
                  const firstShift = getShiftTimes(people[0]);
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={chosen}
                      disabled={planning}
                      title={`عرض مناوبات ${labelDepartment(d)}`}
                      onClick={() => setDepartmentId(d.id)}
                      className={`min-h-11 sm:min-h-9 text-right px-3 py-1.5 rounded-xl border text-xs transition-colors inline-flex flex-wrap items-center gap-x-2 gap-y-0.5 ${
                        chosen ? 'border-blue-500 ring-1 ring-blue-500 bg-blue-50/40' : 'border-emerald-200 bg-emerald-50/60 hover:bg-emerald-50'
                      }`}
                    >
                      <span className="font-bold text-slate-900">{labelDepartment(d)}:</span>
                      <span className="text-emerald-900 font-medium">{people.map((p) => p.userName).join('، ')}</span>
                      {firstShift.start && firstShift.end && (
                        <bdi dir="ltr" className="font-mono text-2xs text-slate-500 tabular-nums">{firstShift.start} – {firstShift.end}</bdi>
                      )}
                    </button>
                  );
                })}
              </div>
            )}
            {showEmptyDepts && emptyDepts.length > 0 && (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-6 gap-2 pt-2 border-t border-slate-100">
                {emptyDepts.map(({ dept: d }) => {
                  const chosen = d.id === departmentId;
                  return (
                    <button
                      key={d.id}
                      type="button"
                      aria-pressed={chosen}
                      disabled={planning}
                      title={`عرض مناوبات ${labelDepartment(d)}`}
                      onClick={() => setDepartmentId(d.id)}
                      className={`text-right p-2.5 rounded-xl border text-xs transition-colors ${
                        chosen ? 'border-blue-500 ring-1 ring-blue-500' : 'border-slate-200'
                      } bg-slate-50/70 hover:bg-slate-100`}
                    >
                      <span className="font-bold text-slate-800 block">{labelDepartment(d)}</span>
                      <span className="block mt-0.5 truncate text-amber-800">لا يوجد مناوب</span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
};
