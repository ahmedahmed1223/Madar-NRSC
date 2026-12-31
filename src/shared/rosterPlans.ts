import type { User } from '../types';
import { ENTITY_ID_PATTERN } from './collections';
import { addDaysIso } from './dates';
import { departmentIdOf, type Department } from './departments';
import { rosterClockMinutes, rosterDay, shiftAtClock, type RosterEntry } from './roster';

export const MAX_ROSTER_PROJECTION_DAYS = 62;
export const MAX_ROSTER_INTERVAL_WEEKS = 52;
export const MAX_ROSTER_PLAN_SLOTS = 40;
export const MAX_ROSTER_SHIFT_LABEL = 80;

export const ROSTER_SHIFT_CATEGORIES = { standard:'عادية', night:'ليلية', emergency:'طارئة', remote:'عن بُعد' } as const;
export type RosterShiftCategory = keyof typeof ROSTER_SHIFT_CATEGORIES;

export interface RosterShiftType {
  kind: 'shift';
  id: string;
  departmentId: string;
  stationId: string;
  label: string;
  start: string;
  end: string;
  category?: RosterShiftCategory;
  archived?: boolean;
}

export interface RosterPlanSlot {
  shiftId: string;
  label: string;
  start: string;
  end: string;
  /** Gregorian weekday, 0 Sunday through 6 Saturday. */
  weekdays: number[];
}

export interface RosterPlan {
  kind: 'plan';
  id: string;
  departmentId: string;
  stationId: string;
  employeeId?: string;
  startsOn: string;
  endsOn?: string;
  intervalWeeks: number;
  /** Empty slots explicitly schedule rest instead of falling back to a department's plan. */
  slots: RosterPlanSlot[];
}

export type RosterPlanRecord = RosterShiftType | RosterPlan;
export type RosterPlanMember = Pick<User, 'id' | 'fullName' | 'departmentId' | 'department' | 'stationId' | 'isActive' | 'deletedAt'>;

function identifier(value: unknown): value is string {
  return typeof value === 'string' && ENTITY_ID_PATTERN.test(value);
}

function hoursError(value: Record<string, unknown>): string | null {
  if (typeof value.label !== 'string' || !value.label.trim() || value.label.trim().length > MAX_ROSTER_SHIFT_LABEL) {
    return 'اسم الوردية مطلوب ولا يتجاوز ' + MAX_ROSTER_SHIFT_LABEL + ' حرفًا.';
  }
  const start = rosterClockMinutes(value.start);
  const end = rosterClockMinutes(value.end);
  if (start === null || end === null || start === end) return 'اختر وقتَي بدء وانتهاء مختلفين وصالحين للوردية.';
  return null;
}

function object(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value);
}

/** Shape validation only. The server separately validates scope and resolves active shift snapshots. */
export function rosterPlanRecordError(value: unknown): string | null {
  if (!object(value) || !identifier(value.id) || !identifier(value.departmentId) || !identifier(value.stationId)) {
    return 'معرّف الوردية أو القسم أو المحطة غير صالح.';
  }
  if (value.kind === 'shift') {
    if (value.category !== undefined && (typeof value.category !== 'string' || !Object.hasOwn(ROSTER_SHIFT_CATEGORIES, value.category))) return 'تصنيف الوردية غير صالح.';
    if (value.archived !== undefined && typeof value.archived !== 'boolean') return 'حالة أرشفة الوردية غير صالحة.';
    return hoursError(value);
  }
  if (value.kind !== 'plan' || (value.employeeId !== undefined && !identifier(value.employeeId))) {
    return 'نوع خطة الدوام أو معرّف الموظف غير صالح.';
  }
  if (!rosterDay(value.startsOn) || (value.endsOn !== undefined && (!rosterDay(value.endsOn) || value.endsOn < value.startsOn))) {
    return 'اختر تاريخ بداية صحيحًا وتاريخ نهاية يوافق البداية أو يليها.';
  }
  if (typeof value.intervalWeeks !== 'number' || !Number.isInteger(value.intervalWeeks) ||
    value.intervalWeeks < 1 || value.intervalWeeks > MAX_ROSTER_INTERVAL_WEEKS) {
    return 'فاصل التكرار يجب أن يكون من أسبوع إلى ' + MAX_ROSTER_INTERVAL_WEEKS + ' أسبوعًا.';
  }
  if (!Array.isArray(value.slots) || value.slots.length > MAX_ROSTER_PLAN_SLOTS) {
    return 'لا يمكن إضافة أكثر من ' + MAX_ROSTER_PLAN_SLOTS + ' وردية إلى الخطة.';
  }
  const occupied = new Map<string, Set<number>>();
  const spans: { start: number; end: number }[] = [];
  const minutesPerDay = 1_440;
  const minutesPerWeek = minutesPerDay * 7;
  for (const slot of value.slots) {
    if (!object(slot) || !identifier(slot.shiftId) || !Array.isArray(slot.weekdays) || slot.weekdays.length < 1 || slot.weekdays.length > 7) {
      return 'اختر وردية ويومًا واحدًا على الأقل لكل بند.';
    }
    const error = hoursError(slot);
    if (error) return error;
    const start = rosterClockMinutes(slot.start)!;
    const end = rosterClockMinutes(slot.end)!;
    const days = occupied.get(slot.shiftId) ?? new Set<number>();
    for (const day of slot.weekdays) {
      if (!Number.isInteger(day) || day < 0 || day > 6 || days.has(day)) return 'أيام الوردية غير صالحة أو مكررة.';
      days.add(day);
      const offset = ((day + 1) % 7) * minutesPerDay;
      spans.push({ start: offset + start, end: offset + end + (end < start ? minutesPerDay : 0) });
    }
    occupied.set(slot.shiftId, days);
  }
  spans.sort((a, b) => a.start - b.start);
  for (let i = 1; i < spans.length; i++) {
    if (spans[i].start < spans[i - 1].end) return 'أوقات الورديات تتداخل في الخطة.';
  }
  if (value.intervalWeeks === 1 && spans.length && spans[spans.length - 1].end > spans[0].start + minutesPerWeek) {
    return 'أوقات الورديات تتداخل بين نهاية الأسبوع وبداية الأسبوع التالي.';
  }
  return null;
}

function ordinal(day: string) {
  return Date.parse(day + 'T00:00:00Z') / 86_400_000;
}

function weekday(day: string) {
  return new Date(day + 'T00:00:00Z').getUTCDay();
}

export function rosterProjectionRangeError(from: unknown, to: unknown): string | null {
  if (!rosterDay(from) || !rosterDay(to) || from > to) return 'فترة جدول المناوبات غير صالحة.';
  if (ordinal(to) - ordinal(from) >= MAX_ROSTER_PROJECTION_DAYS) return 'اعرض مدة لا تتجاوز ' + MAX_ROSTER_PROJECTION_DAYS + ' يومًا.';
  return null;
}

type PlanVersion = { plan: RosterPlan; firstWeek: number };
const scopeKey = (station: string, department: string, employee = '') => station + '/' + department + '/' + employee;
const dayKey = (date: string, departmentId: string, userId: string) => date + '/' + departmentId + '/' + userId;

function versionsOf(records: readonly RosterPlanRecord[]) {
  const result = new Map<string, PlanVersion[]>();
  for (const record of records) {
    if (record.kind !== 'plan' || (record as { deletedAt?: string }).deletedAt || rosterPlanRecordError(record)) continue;
    const key = scopeKey(record.stationId, record.departmentId, record.employeeId);
    const versions = result.get(key) ?? [];
    versions.push({ plan: record, firstWeek: ordinal(record.startsOn) - ((weekday(record.startsOn) + 1) % 7) });
    result.set(key, versions);
  }
  for (const versions of result.values()) {
    versions.sort((a, b) => a.plan.startsOn < b.plan.startsOn ? -1 : a.plan.startsOn > b.plan.startsOn ? 1 :
      a.plan.id < b.plan.id ? -1 : a.plan.id > b.plan.id ? 1 : 0);
  }
  return result;
}

function currentVersion(versions: PlanVersion[], date: string): PlanVersion | undefined {
  let low = 0;
  let high = versions.length;
  while (low < high) {
    const middle = (low + high) >>> 1;
    if (versions[middle].plan.startsOn <= date) low = middle + 1;
    else high = middle;
  }
  const winner = versions[low - 1];
  // Once an effective version expires, older versions never come back in the same scope.
  return winner && (!winner.plan.endsOn || winner.plan.endsOn >= date) ? winner : undefined;
}

function scopedMembers(versions: Map<string, PlanVersion[]>, members: readonly RosterPlanMember[], departments?: readonly Department[]) {
  return members.flatMap(member => {
    if (!member.stationId || member.isActive === false || member.deletedAt) return [];
    const departmentId = departmentIdOf(member, departments);
    if (!departmentId) return [];
    const individual = versions.get(scopeKey(member.stationId, departmentId, member.id)) ?? [];
    const department = versions.get(scopeKey(member.stationId, departmentId)) ?? [];
    return individual.length || department.length ? [{ member, departmentId, individual, department }] : [];
  });
}

/** Whether one plan has a scheduled shift on the day, for preview before saving. */
export function rosterPlanRunsOn(plan: RosterPlan, date: string): boolean {
  if (!rosterDay(date) || !rosterDay(plan.startsOn) || date < plan.startsOn || !!plan.endsOn && date > plan.endsOn) return false;
  const firstWeek = ordinal(plan.startsOn) - ((weekday(plan.startsOn) + 1) % 7);
  return Math.floor((ordinal(date) - firstWeek) / 7) % plan.intervalWeeks === 0 &&
    plan.slots.some(slot => slot.weekdays.includes(weekday(date)));
}

/** An active plan remains a known schedule on rest days and off-weeks. */
export function scheduledPlanUserIds(records: readonly RosterPlanRecord[], members: readonly RosterPlanMember[], date: string, departments?: readonly Department[]): Set<string> {
  if (!rosterDay(date)) return new Set();
  return new Set(scopedMembers(versionsOf(records), members, departments)
    .filter(person => currentVersion(person.individual, date) || currentVersion(person.department, date))
    .map(person => person.member.id));
}

/** Bounded reporting projection using a single validated plan/version index.
 * Active schedules are known even on non-working days. */
export function scheduledPlanUsersByDay(records:readonly RosterPlanRecord[],members:readonly RosterPlanMember[],from:string,to:string,departments?:readonly Department[]){
  const result=new Map<string,Set<string>>();
  if(rosterProjectionRangeError(from,to))return result;
  const people=scopedMembers(versionsOf(records),members,departments);
  for(let date=from;date<=to;date=addDaysIso(date,1))result.set(date,new Set(people.filter(p=>currentVersion(p.individual,date)||currentVersion(p.department,date)).map(p=>p.member.id)));
  return result;
}

/** Expand only a requested range. Rules and historical revisions remain compressed in storage. */
export function projectRoster(
  entries: readonly RosterEntry[],
  records: readonly RosterPlanRecord[],
  members: readonly RosterPlanMember[],
  from: string,
  to: string,
  departments?: readonly Department[],
): RosterEntry[] {
  if (rosterProjectionRangeError(from, to)) return [];
  const explicit = entries.filter(entry => entry.date >= from && entry.date <= to && !entry.deletedAt);
  const prior = new Set(explicit.map(entry => dayKey(entry.date, entry.departmentId, entry.userId)));
  const scheduled = scopedMembers(versionsOf(records), members, departments);
  if (scheduled.length === 0) return explicit;
  const range: { date: string; ordinal: number; weekday: number }[] = [];
  for (let date = from; date <= to; date = addDaysIso(date, 1)) {
    range.push({ date, ordinal: ordinal(date), weekday: weekday(date) });
    if (date === to) break;
  }
  const result = [...explicit];
  for (const person of scheduled) {
    for (const day of range) {
      const { departmentId, member } = person;
      if (prior.has(dayKey(day.date, departmentId, member.id))) continue;
      const effective = currentVersion(person.individual, day.date) ?? currentVersion(person.department, day.date);
      if (!effective || Math.floor((day.ordinal - effective.firstWeek) / 7) % effective.plan.intervalWeeks !== 0) continue;
      for (const slot of effective.plan.slots) {
        if (!slot.weekdays.includes(day.weekday)) continue;
        result.push({
          id: 'roster-plan/' + effective.plan.id + '/' + member.id + '/' + day.date + '/' + slot.shiftId,
          date: day.date, departmentId, shift: shiftAtClock(slot.start), userId: member.id, userName: member.fullName,
          startTime: slot.start, endTime: slot.end, shiftLabel: slot.label,
          shiftTypeId: slot.shiftId, generatedFrom: effective.plan.id, stationId: effective.plan.stationId,
        });
      }
    }
  }
  return result;
}
