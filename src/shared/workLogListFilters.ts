import { matchesQuery } from './search';
import { stationWall } from './stationTime';

export const WORK_LOG_SEARCH_LIMIT = 160;
export const WORK_LOG_SORT_OPTIONS = ['recent', 'oldest', 'title'] as const;
export type WorkLogSort = (typeof WORK_LOG_SORT_OPTIONS)[number];
export type WorkLogListFilters = { from?: string; to?: string; timeFrom?: string; timeTo?: string; q?: string };
type DatedWork = { workDate: string; title: string; activityAt?: string };

export function workLogClock(activityAt: string | undefined, zone: string) {
  const time = Date.parse(activityAt ?? '');
  return Number.isFinite(time) ? stationWall(time, zone).clock.slice(0, 5) : '';
}

export function workLogListMatches(row: { workDate: string; activityAt?: string }, filters: WorkLogListFilters, zone: string, ...text: unknown[]) {
  if ((filters.from && row.workDate < filters.from) || (filters.to && row.workDate > filters.to)) return false;
  if (filters.timeFrom || filters.timeTo) {
    const time = workLogClock(row.activityAt, zone);
    if (!time || (filters.timeFrom && time < filters.timeFrom) || (filters.timeTo && time > filters.timeTo)) return false;
  }
  return !filters.q?.trim() || matchesQuery(filters.q, ...text);
}

export function compareWorkLogRows(order: WorkLogSort, left: DatedWork, right: DatedWork) {
  const byTitle = left.title.localeCompare(right.title, 'ar');
  if (order === 'title' && byTitle) return byTitle;
  const byDate = left.workDate.localeCompare(right.workDate) || (left.activityAt ?? '').localeCompare(right.activityAt ?? '');
  return (order === 'oldest' ? byDate : -byDate) || byTitle;
}
