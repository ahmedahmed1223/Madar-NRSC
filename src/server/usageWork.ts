import type { NewsroomDatabase } from './db';
import type { AuthContext } from './auth';
import { completionDate, entryStation, reportCompletions, type CompletionSnapshot } from './workLog';
import { canManageWorkLogScope, workLogDepartments } from '../shared/workLogScope';
import { workLogReport, type WorkLogReportEntry } from '../shared/workLogReport';
import { pendingCgWorkLog } from '../shared/workLogCompletedWork';
import type { EffectiveOversight } from '../shared/managementReports';
import type { UsageFilters, UsageWork } from '../shared/userUsageReport';
import { ALL_USAGE, UNASSIGNED_USAGE } from '../shared/userUsageReport';
import { departmentsOf } from '../shared/departments';
import { moduleAllowed } from './moduleAccess';

import { reportPageReader } from './managementScope';
const empty: UsageWork = { available: false };
type Entry = { departmentId?: string; stationId?: string; employeeId: string };

/** Aggregate only. No employee's story titles, custom values or attachments enter the report payload. */
export function usageWork(db: NewsroomDatabase, auth: AuthContext, allowed: Set<string>, filters: UsageFilters, zone: string,
  now: number, oversight: EffectiveOversight | null, usageRule: EffectiveOversight | null, notes: string[]): UsageWork {
  const settings = db.getRow('settings', 'singleton')?.d;
  const depts = departmentsOf(settings);
  if (!auth.can('workLog.view') || !(oversight ? oversight.active : workLogDepartments(auth, depts, settings).length)) return empty;
  if (!allowed.size) return { available: true, rows: [], departments: [] };
  const snapshot = {} as CompletionSnapshot;
  const reader=reportPageReader(db);
  for (const kind of ['tasks', 'productionCards', 'workLogEntries', 'workLogCompletions'] as const) {
    const rows = [...reader.read(kind)];
    if (reader.partial) {
      notes.push("تجاوز مصدر سجل العمل حد الملخص الفوري. لا تُحسب السجلات الناقصة كصفر.");
      return empty;
    }
    snapshot[kind] = rows;
  }
  const stations = filters.stationIds || (filters.stationId === ALL_USAGE ? [] : [filters.stationId]);
  function accepts(row: Entry) {
    if (!row.departmentId || !allowed.has(row.employeeId)) return false;
    // Both scopes refer to the recorded activity, even when an account moved or now works at another station.
    if (usageRule && !usageRule.allows(row.stationId,row.departmentId)) return false;
    if (auth.user.stationScopeIds != null && (!row.stationId || !auth.user.stationScopeIds.includes(row.stationId))) return false;
    if (!moduleAllowed(auth, 'reports', row.stationId)) return false;
    if (stations.length && !stations.includes(row.stationId || UNASSIGNED_USAGE)) return false;
    if (filters.departmentId !== ALL_USAGE && row.departmentId !== filters.departmentId) return false;
    if (!moduleAllowed(auth, 'tasks', entryStation(row, depts))) return false;
    return oversight ? oversight.allows(row.stationId, row.departmentId)
      : canManageWorkLogScope(auth, {departmentId: row.departmentId, stationId: row.stationId}, depts, settings);
  }
  const inPeriod = (day: string) => day >= filters.from && day <= filters.to;
  const timely = (iso?: string) => !iso || Date.parse(iso) <= now;
  const manual = snapshot.workLogEntries.filter(({d}) => !d.deletedAt && accepts(d) && timely(d.createdAt))
    .map(({d}) => ({...d, countStationId: entryStation(d, depts)}));
  const photos = new Set(manual.filter(d => d.templateSnapshot?.profile === 'photography' && inPeriod(d.workDate)).map(d => d.id));
  const completed = reportCompletions(db, auth, accepts, id => photos.has(id), snapshot)
    .filter(item => timely(item.completedAt)).map(item => ({
      ...item, departmentId: item.departmentId!, countStationId: entryStation(item, depts),
      status: item.reviewStatus ?? 'recorded' as const,
      delivery: {completedAt: item.completedAt, stepId: item.stepId}, templateId: item.source.kind,
      workDate: completionDate(item, zone),
    }));
  const pending = snapshot.tasks.flatMap(({d}) => {
    const item = pendingCgWorkLog(d);
    return item && accepts(item) && timely(item.activityAt) ? [{
      ...item, departmentId: item.departmentId!, templateId: item.kind,
      status: 'pending' as const, source: {kind: item.kind, id: item.id},
    }] : [];
  });
  const all: WorkLogReportEntry[] = [...manual, ...completed, ...pending];
  const { employees, departments } = workLogReport(all, {from: filters.from, to: filters.to});
  departments.sort((a, b) => b.counted - a.counted || a.id.localeCompare(b.id));
  return { available: true, rows: employees, departments };
}
