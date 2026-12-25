import { addDaysIso, zoneOffsetMinutes } from './dates';
import { stationWall } from './stationTime';
import { isDepartmentId, type Department } from './departments';

export const SHIFTS = [
  { id: 'MORNING', name: 'الصباحية', start: '06:00', end: '14:00' },
  { id: 'EVENING', name: 'المسائية', start: '14:00', end: '22:00' },
  { id: 'NIGHT', name: 'الليلية', start: '22:00', end: '06:00' },
] as const;

export type ShiftId = (typeof SHIFTS)[number]['id'];

export interface RosterEntry {
  id: string;
  date: string; // YYYY-MM-DD (the day the shift starts)
  departmentId: string;
  shift: ShiftId;
  userId: string;
  userName: string;
  /** Shift lead / point of contact for the department. */
  isLead?: boolean;
  notes?: string;
  createdBy?: string;
  deletedAt?: string;
  /** Projected shifts keep their named hours independently from the operational handover bucket. */
  startTime?: string;
  endTime?: string;
  shiftLabel?: string;
  shiftTypeId?: string;
  generatedFrom?: string;
  /** Stable suffix permits several custom shifts in the same operational bucket. */
  assignmentId?: string;
  stationId?: string;
}

export const rosterEntryId = (e: Pick<RosterEntry, 'date' | 'departmentId' | 'shift' | 'userId' | 'assignmentId'>) =>
  [e.date, e.departmentId, e.shift, e.userId, ...(e.assignmentId ? [e.assignmentId] : [])].join(':');

/** 9.5 copied unknown assignmentId properties while deriving the legacy base ID.
 * Recognize only that exact compatible shape, without changing its stored identity.
 */
export function canonicalLegacyRosterCopy(entry: RosterEntry): RosterEntry {
  if (typeof entry.assignmentId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(entry.assignmentId) ||
      typeof entry.stationId !== 'string' || !entry.stationId || entry.startTime === undefined || !rosterHours(entry) ||
      typeof entry.shiftLabel !== 'string' || !entry.shiftLabel.trim() || shiftAtClock(entry.startTime) !== entry.shift) return entry;
  const { assignmentId: _, ...legacy } = entry;
  return entry.id === rosterEntryId(legacy) ? legacy : entry;
}

export const shiftName = (id: string) => SHIFTS.find((s) => s.id === id)?.name || id;

export function previewRosterCopy(rows: RosterEntry[], start: string, departmentId?: string) {
  const end = addDaysIso(start, 7);
  const candidates = rows.filter(e => !e.deletedAt && (!departmentId || e.departmentId === departmentId) && e.date >= start && e.date < end);
  const copies: RosterEntry[] = [];
  const skipped: string[] = [];
  for (const { createdBy: _, ...row } of candidates) {
    const copy = { ...canonicalLegacyRosterCopy(row), date: addDaysIso(row.date, 7) };
    copy.id = rosterEntryId(copy);
    const slot = rosterEntryWindow(copy);
    const others = [...rows, ...copies].filter(e => !e.deletedAt && e.userId === copy.userId);
    const match = others.find(e => rosterEntryId(canonicalLegacyRosterCopy(e)) === copy.id);
    const reason = row.generatedFrom ? 'ضمن خطة متكررة' : match
      ? JSON.stringify(rosterHours(match)) === JSON.stringify(rosterHours(copy)) && !!match.isLead === !!copy.isLead ? 'مطابقة' : 'تعارض'
      : !slot || others.some(e => {
        const other = rosterEntryWindow(e);
        return other && other.start < slot.end && slot.start < other.end;
      }) ? 'تعارض' : '';
    if (reason) skipped.push([copy.date, copy.userName, reason].join(' · '));
    else copies.push(copy);
  }
  const gaps = new Set<string>();
  for (const row of candidates) {
    const date = addDaysIso(row.date, 7);
    const covered = [...rows, ...copies].filter(e => !e.deletedAt && e.departmentId === row.departmentId && e.date === date && e.shift === row.shift);
    if (!covered.some(e => e.isLead)) gaps.add([date, shiftName(row.shift), covered.length ? 'بلا مسؤول' : 'بلا تغطية'].join(' · '));
  }
  return { copies, skipped, gaps: [...gaps] };
}

export function rosterDay(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const epoch = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(epoch) && value.slice(0, 4) >= '0100' && new Date(epoch).toISOString().slice(0, 10) === value;
}

export function rosterClockMinutes(value: unknown): number | null {
  if (typeof value !== 'string' || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value)) return null;
  return Number(value.slice(0, 2)) * 60 + Number(value.slice(3, 5));
}

/** Operational shift bucket retained for existing handover and coverage references. */
export function shiftAtClock(clock: string): ShiftId {
  const hour = Number(clock.slice(0, 2));
  if (hour >= 6 && hour < 14) return 'MORNING';
  if (hour >= 14 && hour < 22) return 'EVENING';
  return 'NIGHT';
}

/** Validation shared by the browser and the server for explicit legacy assignments. */
export function rosterEntryError(e: any, departments?: readonly Department[]): string | null {
  if (!e || typeof e !== 'object') return 'بيانات المناوبة غير صالحة';
  if (!rosterDay(e.date)) return 'تاريخ المناوبة غير صالح';
  if (!isDepartmentId(e.departmentId, departments)) return 'القسم غير معروف';
  if (!SHIFTS.some((s) => s.id === e.shift)) return 'الوردية غير معروفة';
  if (typeof e.userId !== 'string' || !e.userId) return 'يجب اختيار الموظف';
  if (e.assignmentId !== undefined && (typeof e.assignmentId !== 'string' || !/^[A-Za-z0-9_-]{1,32}$/.test(e.assignmentId) || e.startTime === undefined || !e.stationId)) return 'معرّف المناوبة المخصصة غير صالح';
  if (e.id !== rosterEntryId(e) || e.id.length > 128) return 'معرّف المناوبة غير متطابق';
  if (e.generatedFrom !== undefined || e.shiftTypeId !== undefined) return 'لا يمكن إنشاء مناوبة خطة متكررة يدوياً.';
  if ([e.startTime,e.endTime,e.shiftLabel].some(value=>value!==undefined)) {
    if (rosterClockMinutes(e.startTime) === null || rosterClockMinutes(e.endTime) === null || !rosterHours(e) || typeof e.shiftLabel !== 'string' || !e.shiftLabel.trim() || e.shiftLabel.length > 80 || shiftAtClock(e.startTime) !== e.shift) return 'اسم المناوبة المخصصة وساعاتها غير صالحة.';
  }
  return null;
}

type EntryHours = Pick<RosterEntry, 'shift' | 'startTime' | 'endTime' | 'shiftLabel'>;

export function rosterHours(entry: EntryHours): { start: string; end: string; label: string } | null {
  if (entry.startTime !== undefined || entry.endTime !== undefined) {
    const start = rosterClockMinutes(entry.startTime);
    const end = rosterClockMinutes(entry.endTime);
    return start !== null && end !== null && start !== end
      ? { start: entry.startTime!, end: entry.endTime!, label: entry.shiftLabel || shiftName(entry.shift) }
      : null;
  }
  const shift = SHIFTS.find(s => s.id === entry.shift);
  return shift ? { start: shift.start, end: shift.end, label: shift.name } : null;
}

const toLocal = (date: string, hhmm: string) => {
  const [y, m, d] = date.split('-').map(Number);
  const [h, min] = hhmm.split(':').map(Number);
  return new Date(y, m - 1, d, h, min).getTime();
};

function stationInstant(date: string, clock: string, zone: string, edge: 'start' | 'end'): number {
  const wall = Date.parse(date + 'T' + clock + ':00Z');
  const minute = 60_000;
  const offsets = new Set([-1440, 0, 1440].map(delta => zoneOffsetMinutes(zone, new Date(wall + delta * minute))));
  const candidates = [...offsets].map(offset => {
    const instant = wall - offset * minute;
    return { instant, difference: instant + zoneOffsetMinutes(zone, new Date(instant)) * minute - wall };
  });
  const exact = candidates.filter(candidate => candidate.difference === 0).map(candidate => candidate.instant);
  if (exact.length) return edge === 'start' ? Math.min(...exact) : Math.max(...exact);
  // In a spring clock gap, shift forward by the size of that gap. This preserves the minute.
  return candidates.filter(candidate => candidate.difference > 0)
    .sort((left, right) => left.difference - right.difference)[0]?.instant ?? NaN;
}

/** Absolute window of a legacy or named roster shift. End times before starts cross midnight. */
export function rosterEntryWindow(entry: Pick<RosterEntry, 'date'> & EntryHours, zone?: string): { start: number; end: number } | null {
  const hours = rosterHours(entry);
  if (!hours || !rosterDay(entry.date)) return null;
  const endDate = hours.end < hours.start ? addDaysIso(entry.date, 1) : entry.date;
  const start = zone ? stationInstant(entry.date, hours.start, zone, 'start') : toLocal(entry.date, hours.start);
  const end = zone ? stationInstant(endDate, hours.end, zone, 'end') : toLocal(endDate, hours.end);
  return end > start ? { start, end } : null;
}

/** Legacy window helper for callers that do not have an occurrence. */
export function shiftWindow(date: string, shift: string): { start: number; end: number } | null {
  const legacy = SHIFTS.find(item => item.id === shift);
  return legacy ? rosterEntryWindow({ date, shift: legacy.id }) : null;
}

/** Entries on duty at the specified instant, optionally limited to one department (leads first). */
export function onDutyAt<T extends RosterEntry>(entries: readonly T[], now = Date.now(), departmentId?: string, zone?: string): T[] {
  const today = stationWall(now, zone).date;
  const previous = addDaysIso(today, -1);
  const windows = new Map<string, ReturnType<typeof rosterEntryWindow>>();
  return entries.filter(entry => {
    if (entry.deletedAt || (departmentId && entry.departmentId !== departmentId) ||
      (entry.date !== today && entry.date !== previous)) return false;
    const key = [entry.date, entry.shift, entry.startTime, entry.endTime].join('/');
    if (!windows.has(key)) windows.set(key, rosterEntryWindow(entry, zone));
    const window = windows.get(key);
    return !!window && now >= window.start && now < window.end;
  }).sort((a, b) => Number(!!b.isLead) - Number(!!a.isLead));
}

/** The legacy operational shift running at the local time and the day it belongs to. */
export function currentShift(now = new Date(), zone?: string): { date: string; shift: ShiftId } {
  const wall = stationWall(now, zone);
  return { date: wall.hours < 6 ? addDaysIso(wall.date, -1) : wall.date, shift: shiftAtClock(wall.clock) };
}

/** A night shift belongs to its start date, even after midnight in the station. */
export function suggestHandoverShifts(now: Date, zone: string, entries: readonly RosterEntry[], departmentId: string, userId: string) {
  const active = onDutyAt(entries, +now, departmentId, zone).find(entry => entry.userId === userId);
  const source = active ?? currentShift(now, zone);
  const next = SHIFTS[(SHIFTS.findIndex(item => item.id === source.shift) + 1) % SHIFTS.length];
  const fallbackDate = source.shift === 'NIGHT' ? addDaysIso(source.date, 1) : source.date;
  const sourceWindow = rosterEntryWindow(source, zone);
  const following = entries.filter(entry => !entry.deletedAt && entry.departmentId === departmentId &&
    entry.date >= source.date && entry.date <= addDaysIso(source.date, 1) &&
    (entry.date !== source.date || entry.shift !== source.shift))
    .map(entry => ({ entry, start: rosterEntryWindow(entry, zone)?.start }))
    .filter(({ start }) => start != null && start >= (sourceWindow?.end ?? +now))
    .sort((a, b) => a.start! - b.start!)[0]?.entry;
  return { sourceDate: source.date, sourceShift: source.shift, recipientDate: following?.date ?? fallbackDate, recipientShift: following?.shift ?? next.id };
}

/** Availability informs assignment; it does not make an employee ineligible. */
export function rosterAvailability(entries: RosterEntry[], zone: string | undefined, now = Date.now(), scheduledUserIds: ReadonlySet<string> = new Set()) {
  const live = entries.filter(entry => !entry.deletedAt);
  const onDuty = new Set(onDutyAt(live, now, undefined, zone).map(entry => entry.userId));
  const scheduled = new Set([...scheduledUserIds, ...live.map(entry => entry.userId)]);
  return (userId: string) => onDuty.has(userId) ? 'على الدوام' : scheduled.has(userId) ? 'خارج الدوام' : 'الدوام غير محدد';
}
