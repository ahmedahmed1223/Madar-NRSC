import { workFocusLinkTotals } from '../shared/workFocus';
import { addDaysIso, stationTimeZone } from '../shared/dates';
import { matchesQuery } from '../shared/search';
import { stationWall } from '../shared/stationTime';
import type { WorkFocus, WorkFocusLink, WorkFocusUsageReport, WorkFocusReportFilters } from '../shared/workFocus';
import type { NewsroomDatabase } from './db';
import { linksForFocus, recordReader, targetKey, type FocusTarget } from './workFocusRecords';
import type { FocusScope } from './workFocusScope';

export function summarizeWorkFocusUsage(
  db: NewsroomDatabase,
  scope: FocusScope,
  reader: ReturnType<typeof recordReader>,
  focuses: readonly WorkFocus[],
  directLinks: (focusId: string) => FocusTarget[],
  filters: WorkFocusReportFilters,
  stationAllowed: (stationId?: string) => boolean,
): Omit<WorkFocusUsageReport, 'categories'> {
  const to = scope.today;
  const from = addDaysIso(to, 1 - filters.days);
  const zone = stationTimeZone(scope.settings?.defaultTimezone) || 'UTC';
  const byId = new Map(focuses.map(item => [item.id, item]));
  const unique = new Map<string, WorkFocusLink>();
  const rows = [];
  const dayOf = (value?: string) => {
    if (!value) return '';
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
    const instant = Date.parse(value);
    return Number.isFinite(instant) ? stationWall(instant, zone).date : '';
  };

  for (const focus of focuses) {
    const parentTitle = focus.parentId ? byId.get(focus.parentId)?.title : undefined;
    if (focus.startsOn > to || focus.endsOn < from ||
      (filters.station && focus.stationIds.length && !focus.stationIds.includes(filters.station)) ||
      (filters.department && focus.departmentIds.length && !focus.departmentIds.includes(filters.department)) ||
      (filters.category && focus.category?.id !== filters.category) ||
      (filters.state && focus.state !== filters.state) ||
      !matchesQuery(filters.query ?? '', focus.title, focus.category?.name, parentTitle)) continue;

    const links = linksForFocus(db, reader, focus, directLinks(focus.id)).filter(link => {
      if (!stationAllowed(link.stationId) || (filters.station && link.stationId !== filters.station) ||
        (filters.department && link.departmentId !== filters.department) ||
        (filters.kind && link.kind !== filters.kind)) return false;
      const day = dayOf(link.date);
      return day >= from && day <= to;
    });
    for (const link of links) unique.set(targetKey(link), link);
    rows.push({
      id: focus.id, title: focus.title, parentTitle, category: focus.category?.name, state: focus.state,
      startsOn: focus.startsOn, endsOn: focus.endsOn, ...workFocusLinkTotals(links, to),
    });
  }
  rows.sort((a, b) => b.linked - a.linked || a.title.localeCompare(b.title, 'ar'));
  const links = [...unique.values()];
  const bucket = (idOf: (link: WorkFocusLink) => string) => {
    const counts = new Map<string, number>();
    for (const link of links) {
      const id = idOf(link);
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    return [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count || a.id.localeCompare(b.id));
  };
  return {
    from, to, rows,
    totals: { ...workFocusLinkTotals(links, to), focuses: rows.length, used: rows.filter(item => item.linked > 0).length },
    byKind: bucket(link => link.kind),
    byStation: bucket(link => link.stationId ?? ''),
    byDepartment: bucket(link => link.departmentId ?? ''),
    stations: scope.stations,
    departments: scope.choices,
  };
}
