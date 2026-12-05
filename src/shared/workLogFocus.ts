import type { WorkLogReferenceKind } from './workLogTemplates';
import type { WorkFocus } from './workFocus';
import { stationWall } from './stationTime';

export const WORK_LOG_FOCUS_PERIODS = ['active', '7', '30', 'custom'] as const;
export type WorkLogFocusPeriod = typeof WORK_LOG_FOCUS_PERIODS[number];

export function workLogReferenceHasPeriod(kind: WorkLogReferenceKind) {
  return kind !== 'employee' && kind !== 'department' && kind !== 'station' && kind !== 'resource';
}

export type WorkLogFocusDates = { createdOn: string; startsOn: string; endsOn: string };

export function workLogFocusMatches(focus: WorkLogFocusDates, workDate: string, today: string,
  period: WorkLogFocusPeriod, from?: string, to?: string) {
  if (workDate < focus.startsOn || workDate > focus.endsOn) return false;
  return workLogCreationMatches(focus.createdOn, today, period, from, to);
}

export function workLogCreationMatches(createdOn: string | undefined, today: string, period: WorkLogFocusPeriod, from?: string, to?: string) {
  if (period === 'active' || (period === 'custom' && !from && !to)) return true;
  if (!createdOn) return false;
  if (period === 'custom') return (!from || createdOn >= from) && (!to || createdOn <= to);
  const earliest = new Date(today + 'T00:00:00Z');
  earliest.setUTCDate(earliest.getUTCDate() - Number(period) + 1);
  return createdOn >= earliest.toISOString().slice(0, 10) && createdOn <= today;
}

export function workLogFocusDates(focus: WorkFocus, timeZone: string): WorkLogFocusDates {
  return {
    startsOn: focus.startsOn, endsOn: focus.endsOn,
    createdOn: stationWall(Date.parse(focus.createdAt), timeZone).date,
  };
}
