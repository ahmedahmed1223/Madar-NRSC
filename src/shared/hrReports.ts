/** HR reports are read-only projections of the roster and work-log sources.
 * No attendance, compensation, health reasons, or productivity ratings are inferred. */
import type { User, SystemSettings } from '../types';
import { departmentsOf, departmentStationIds } from './departments';
import { rosterScope } from './rosterScope';
import { hasStationScopeRestriction, stationGroupsOf, stationScope, stationsOf } from './stations';
import { addDaysIso } from './dates';
import { rosterDay, rosterEntryWindow } from './roster';
import { leaveOverlaps, leaveOverlapsShift, type LeaveRequest } from './rosterLeaves';
import type { RosterCenterResponse, RosterCenterCoverage, RosterCenterMember, RosterCenterConflict } from './rosterCenter';
import { loadByPerson, type WorkItem } from './workload';
import { stationWallTime } from './stationWallTime';

export interface HrRange { from: string; to: string }
export interface HrReportScope extends HrRange { stationId: string; departmentId: string }
export interface HrScopeOption { stationId: string; stationName: string; departmentId: string; departmentName: string }

export function validHrRange(range: HrRange) {
  return rosterDay(range.from) && rosterDay(range.to) && range.from <= range.to && range.to <= addDaysIso(range.from, 30);
}

/** Mirror the station/department intersection of rosterScope and the server
 * binding check. The server is still authoritative, including its module gate. */
export function hrReportScopes(actor: User, can: (permission: string) => boolean, settings: SystemSettings): HrScopeOption[] {
  const stations = stationsOf(settings), departments = departmentsOf(settings);
  const managed = rosterScope(actor, can, settings);
  const allowedStations = stationScope(stations, actor, stationGroupsOf(settings));
  const allStations = !hasStationScopeRestriction(actor) && can('system.settings');
  return departments.filter(department => !department.archived && managed.canManageDepartment(department.id)).flatMap(department => {
    const departmentStations = departmentStationIds(department, departments);
    return stations.filter(station => (allStations || allowedStations.has(station.id))
      && (!departmentStations || departmentStations.includes(station.id)))
      .map(station => ({ stationId: station.id, stationName: station.name, departmentId: department.id, departmentName: department.name }));
  });
}

const shortage = (row: { available: number; minimum: number }) => row.minimum > 0 && row.available < row.minimum;
function coverageSummary(data: RosterCenterCoverage) {
  return {
    coverage: data.coverage.map(({ date, planned, available, minimum }) => ({ date, planned, available, minimum })),
    periodCoverage: data.periodCoverage.map(({ date, shiftId, label, start, end, planned, available, minimum }) =>
      ({ date, shiftId, label, start, end, planned, available, minimum })),
    shortDays: data.coverage.filter(shortage).length,
    shortPeriods: data.periodCoverage.filter(shortage).length,
    thresholdDays: data.coverage.filter(row => row.minimum > 0).length,
    thresholdPeriods: data.periodCoverage.filter(row => row.minimum > 0).length,
  };
}
export type HrCoverageSummary = ReturnType<typeof coverageSummary>;
export const hrConflictLabels: Record<RosterCenterConflict['kind'], string> = {
  rest: 'راحة بين مناوبتين أقل من الحد المهيأ', overlap: 'مناوبات متداخلة', leave: 'تعارض مع إجازة', 'existing-plan': 'تعارض مع خطة منشورة', 'invalid-member': 'عضو غير مؤهل',
};

export function summarizeHrRoster(data: RosterCenterResponse, scope: HrReportScope, zone: string) {
  const ids = new Set(data.members.map(member => member.id));
  const entries = data.entries.filter(entry => !entry.deletedAt && ids.has(entry.userId) && entry.departmentId === scope.departmentId
    && (!entry.stationId || entry.stationId === scope.stationId) && entry.date >= scope.from && entry.date <= scope.to);
  const members = data.members.map(({ id, name }) => {
    const shifts = entries.filter(entry => entry.userId === id).map(entry => ({ entry, window: rosterEntryWindow(entry, zone) }));
    return { id, name, plannedShifts: shifts.length,
      plannedHours: shifts.reduce((hours, shift) => hours + (shift.window ? (shift.window.end - shift.window.start) / 3600000 : 0), 0) };
  });
  const approvedLeaves = data.approvedLeaves.filter(leave => ids.has(leave.userId));
  const overlappingLeaves = approvedLeaves.filter(leave => leaveOverlaps(leave, scope));
  // Also include an approved leave on the next civil date that overlaps a published night shift.
  const leaveShiftConflicts = entries.filter(entry => approvedLeaves.some(leave => leave.userId === entry.userId && leaveOverlapsShift(leave, entry))).length;
  const counts = new Map<RosterCenterConflict['kind'], number>();
  for (const issue of data.conflicts) counts.set(issue.kind, (counts.get(issue.kind) || 0) + 1);
  return {
    members, plannedShifts: entries.length,
    plannedHours: Number.isFinite(data.report.plannedHours) && data.report.plannedHours >= 0 ? data.report.plannedHours : null,
    published: coverageSummary(data),
    forecast: data.forecast ? coverageSummary(data.forecast) : null,
    savedDraft: data.draft?.status === 'DRAFT',
    approvedLeaves: overlappingLeaves.length, leaveShiftConflicts,
    pendingSwaps: data.swaps.filter(swap => swap.status === 'PENDING' || swap.status === 'ACCEPTED').length,
    approvedSwaps: data.swaps.filter(swap => swap.status === 'APPROVED').length,
    draftConflicts: [...counts].map(([kind, count]) => ({ kind, count })),
  };
}
export type HrRosterSummary = ReturnType<typeof summarizeHrRoster>;

export type HrLeaveRow = Pick<LeaveRequest, 'id' | 'userId' | 'departmentId' | 'stationId' | 'from' | 'to' | 'status'>;
export type HrLeaveSummary = { pending: number; approved: number; rejected: number; withdrawn: number };
/** Do not retain reasons, leave categories, decision notes, or personal contact fields. */
export function summarizeHrLeaves(rows: readonly HrLeaveRow[], members: readonly RosterCenterMember[], scope: HrReportScope): HrLeaveSummary {
  const ids = new Set(members.map(member => member.id));
  const result: HrLeaveSummary = { pending: 0, approved: 0, rejected: 0, withdrawn: 0 };
  const seen = new Set<string>();
  for (const row of rows) {
    if (seen.has(row.id) || !ids.has(row.userId) || row.departmentId !== scope.departmentId || row.stationId !== scope.stationId || row.from > scope.to || row.to < scope.from) continue;
    seen.add(row.id);
    switch (row.status) {
      case 'PENDING': result.pending++; break;
      case 'APPROVED': result.approved++; break;
      case 'REJECTED': result.rejected++; break;
      case 'WITHDRAWN': result.withdrawn++; break;
    }
  }
  return result;
}

/** Reuse the workload engine. Open/overdue/blocked are current; done is in
 * the selected station civil-time period. Never combine output with attendance. */
export function scopeHrWorkload(items: WorkItem[], members: readonly RosterCenterMember[], scope: HrReportScope, zone: string) {
  const from = stationWallTime(scope.from, '00:00', zone);
  const to = stationWallTime(addDaysIso(scope.to, 1), '00:00', zone);
  if (from == null || to == null || to <= from) return null;
  const ids = new Set(members.map(member => member.id));
  return loadByPerson(items.filter(item => item.userId && ids.has(item.userId) && item.stationId === scope.stationId),
    members.map(member => ({ id: member.id, fullName: member.name, stationId: scope.stationId })), { from, to })
    .map(({ id, open, overdue, blocked, done }) => ({ id, open, overdue, blocked, done }));
}
export type HrWorkload = NonNullable<ReturnType<typeof scopeHrWorkload>>;
