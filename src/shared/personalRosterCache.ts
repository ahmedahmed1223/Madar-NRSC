import { addDaysIso } from './dates';
import { moveWorkLogMonth } from './workLogListFilters';

export type RosterDateRange = { from: string; to: string };
export type PersonalRosterShift = {
  id: string;
  date: string;
  label: string;
  start: string;
  end: string;
  departmentId: string;
  departmentLabel?: string;
  stationId?: string;
  stationLabel?: string;
  isLead?: boolean;
  leadName?: string;
};
export type SavedRosterMonth = RosterDateRange & { fetchedAt: string; shifts: PersonalRosterShift[] };
export type RosterReview = {
  revision: string;
  changes: { date: string; before: string; after: string }[];
};
export type PersonalRosterResponse = SavedRosterMonth & { userId: string; dbId: string; review?: RosterReview };

function calendarMonth(date: string, offset = 0): RosterDateRange {
  return { from: moveWorkLogMonth(date, offset), to: addDaysIso(moveWorkLogMonth(date, offset + 1), -1) };
}

// Every displayed range is one day, a week, or a calendar month. Only a week can cross a boundary.
export function rosterCacheMonths(range: RosterDateRange) {
  const first = calendarMonth(range.from);
  return range.to > first.to ? [first, calendarMonth(range.to)] : [first];
}

export function rosterCachePreparationMonths(today: string) {
  return [calendarMonth(today), calendarMonth(today, 1), calendarMonth(today, -1)];
}

export function selectSavedRoster(range: RosterDateRange, snapshots: readonly SavedRosterMonth[]) {
  const missing: RosterDateRange[] = [];
  const shifts: PersonalRosterShift[] = [];
  let fetchedAt: string | undefined;
  for (const month of rosterCacheMonths(range)) {
    const from = month.from < range.from ? range.from : month.from;
    const to = month.to > range.to ? range.to : month.to;
    const snapshot = snapshots.find(item => item.from === month.from && item.to === month.to);
    if (!snapshot) {
      missing.push({ from, to });
      continue;
    }
    shifts.push(...snapshot.shifts.filter(shift => shift.date >= from && shift.date <= to));
    if (!fetchedAt || snapshot.fetchedAt < fetchedAt) fetchedAt = snapshot.fetchedAt;
  }
  return { missing, shifts, fetchedAt };
}
