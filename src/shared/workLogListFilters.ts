import { addDaysIso } from './dates';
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

export const WORK_LOG_ROW_KINDS = ['manual', 'task', 'productionCard', 'cgBulletin', 'cgDaily'] as const;
export const WORK_LOG_ROW_STATUSES = ['recorded', 'pending', 'approved', 'returned', 'completed'] as const;
export const WORK_LOG_PAGE_SIZES = [25, 50] as const;
export type WorkLogPageSize = (typeof WORK_LOG_PAGE_SIZES)[number];
export type WorkLogPage = { page: number; pageSize: WorkLogPageSize; total: number; totalPages: number };
export type WorkLogPeriod = 'day' | 'week' | 'month' | 'custom' | 'all';

export const WORK_LOG_ROW_LABELS = {
  manual: 'سجل يدوي', task: 'مهمة', productionCard: 'تكليف', cgBulletin: 'إعداد موجز', cgDaily: 'متابعة العواجل والشريط',
} as const satisfies Record<(typeof WORK_LOG_ROW_KINDS)[number], string>;

export function workLogPage<T>(items: T[], requestedPage: number, pageSize: WorkLogPageSize) {
  const total = items.length;
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(requestedPage, totalPages);
  const offset = (page - 1) * pageSize;
  return { items: items.slice(offset, offset + pageSize), pagination: { page, pageSize, total, totalPages } };
}

export function moveWorkLogMonth(date: string, shift: number): string {
  const [year, month] = date.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1 + shift, 1)).toISOString().slice(0, 10);
}

export function workLogPeriodBounds(date: string, period: WorkLogPeriod) {
  if (period === 'all' || period === 'custom') return null;
  if (period === 'day') return { from: date, to: date };
  if (period === 'month') return { from: moveWorkLogMonth(date, 0), to: addDaysIso(moveWorkLogMonth(date, 1), -1) };
  const weekday = new Date(date + 'T00:00:00Z').getUTCDay();
  const from = addDaysIso(date, -((weekday + 1) % 7));
  return { from, to: addDaysIso(from, 6) };
}
