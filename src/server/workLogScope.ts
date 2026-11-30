import { departmentHead, departmentStationIds, type Department } from '../shared/departments';
import type { WorkLogReportEntry } from '../shared/workLogReport';
import type { AuthContext } from './auth';
import { stationGroupsOf, stationScope, stationsOf, type Station, type StationGroup } from '../shared/stations';

/** Evaluate the department and station recorded at submission, even if the employee moves later. */
export function canManageWorkLogScope(
  auth: AuthContext,
  scope: Pick<WorkLogReportEntry, 'departmentId' | 'stationId'>,
  departments: readonly Department[],
  settings?: { stations?: Station[]; stationGroups?: StationGroup[] },
): boolean {
  const { user } = auth;
  if (user.role === 'SUPER_ADMIN' || user.role === 'ADMIN') return true;
  const department = departments.find(item => item.id === scope.departmentId);
  if (!department) return false;
  const stations = departmentStationIds(department, departments);
  if (stations && (!scope.stationId || !stations.includes(scope.stationId))) return false;
  if (user.role === 'GENERAL_MANAGER' || user.role === 'MAIN_STATION_MANAGER' || user.role === 'STATION_MANAGER') {
    if (!scope.stationId) return user.role === 'GENERAL_MANAGER' && !user.stationId &&
      !user.managedStationIds?.length && !user.managedGroupIds?.length;
    return stationScope(stationsOf(settings), user, stationGroupsOf(settings)).has(scope.stationId);
  }
  if (departmentHead(department.id, departments) === user.id) return true;
  return auth.can('workLog.manage') && user.departmentId === department.id &&
    !!scope.stationId && user.stationId === scope.stationId;
}
