import { departmentsOf, departmentsLedBy, departmentStationIds, findDepartmentId } from '../shared/departments';
import { hasStationScopeRestriction, stationChildrenIds, stationGroupsOf, stationScope, stationsOf } from '../shared/stations';
import { assignedWorkOnly } from '../shared/assignedWork';
import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import type { WorkFocusDraft } from '../shared/workFocus';
import type { SystemSettings } from '../types';
import type { AuthContext } from './auth';

type Scope = Pick<WorkFocusDraft, 'stationIds' | 'departmentIds'>;
export function focusScope(auth: AuthContext, settings: SystemSettings) {
  const { user } = auth;
  const stations = stationsOf(settings);
  const stationIds = stations.map(station => station.id);
  const departments = departmentsOf(settings);
  const active = departments.filter(department => !department.archived);
  const deptStations = new Map(active.map(dept => [dept.id, departmentStationIds(dept, departments)]));
  const groups = stationGroupsOf(settings);
  const restricted = hasStationScopeRestriction(user);
  const ceiling = restricted ? stationScope(stations, user, groups) : undefined;
  const unrestricted = !restricted && (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN' ||
    user.role === 'GENERAL_MANAGER' && !user.stationId && !user.managedStationIds?.length && !user.managedGroupIds?.length);
  const managedStations = new Set<string>();
  if (['MAIN_STATION_MANAGER', 'STATION_MANAGER', 'GENERAL_MANAGER'].includes(user.role)) {
    const managedGroups = groups.filter(group => user.managedGroupIds?.includes(group.id));
    for (const id of [user.stationId, ...(user.managedStationIds || []), ...managedGroups.flatMap(group => group.stationIds)]) {
      if (id && stationIds.includes(id)) {
        managedStations.add(id);
        for (const child of stationChildrenIds(stations, id)) managedStations.add(child);
      }
    }
  }
  if (ceiling) for (const id of [...managedStations]) if (!ceiling.has(id)) managedStations.delete(id);
  const led = new Set(departmentsLedBy(user.id, active).map(department => department.id));
  const ownDept = findDepartmentId(user, departments);
  const servesStation = (dept: string, station: string) => deptStations.has(dept) && (deptStations.get(dept)?.includes(station) ?? true);
  const headAt = (dept: string, station: string) => (!ceiling || ceiling.has(station)) && led.has(dept) && (deptStations.get(dept)?.includes(station) ?? station === user.stationId);
  const canManage = !assignedWorkOnly(auth.can) && (unrestricted || managedStations.size > 0 || led.size > 0);

  function manages(scope: Scope) {
    if (!canManage || unrestricted) return canManage;
    if (scope.stationIds.length) {
      return scope.stationIds.every(station => managedStations.has(station) ||
        scope.departmentIds.length > 0 && scope.departmentIds.some(dept => servesStation(dept, station)) &&
        scope.departmentIds.every(dept => !servesStation(dept, station) || headAt(dept, station)));
    }
    // An unqualified department may expand to new stations in the future. A scoped
    // manager can omit stations only when the department itself has an explicit boundary.
    return scope.departmentIds.length > 0 && scope.departmentIds.every(dept => {
      const bound = deptStations.get(dept);
      return !!bound?.length && bound.every(station => managedStations.has(station) || headAt(dept, station));
    });
  }
  const visibleStation = (station: string) => (!ceiling || ceiling.has(station)) && (unrestricted ||
    station === user.stationId || managedStations.has(station) || [...led].some(dept => headAt(dept, station)));
  function visible(scope: Scope) {
    if (unrestricted || manages(scope)) return true;
    if (!scope.departmentIds.length) return !scope.stationIds.length || scope.stationIds.some(visibleStation);
    return scope.departmentIds.some(dept => {
      if (!scope.stationIds.length && !deptStations.get(dept) && (dept === ownDept || led.has(dept))) return true;
      const selected = scope.stationIds.length ? scope.stationIds : stationIds;
      return selected.some(station => servesStation(dept, station) &&
        (!ceiling || ceiling.has(station)) && (managedStations.has(station) || headAt(dept, station) || dept === ownDept && station === user.stationId));
    });
  }
  const valid = (scope: Scope) => scope.stationIds.every(id => stationIds.includes(id) &&
    (!scope.departmentIds.length || scope.departmentIds.some(dept => servesStation(dept, id)))) &&
    scope.departmentIds.every(dept => deptStations.has(dept) &&
      (!scope.stationIds.length || scope.stationIds.some(station => servesStation(dept, station))));
  const today = stationWall(Date.now(), stationTimeZone(settings?.defaultTimezone) || 'UTC').date;
  return { canManage, manages, visible, valid, today, departments, settings,
    stations: stations.filter(station => visibleStation(station.id)).map(({ id, name }) => ({ id, name })),
    choices: active.filter(dept => visible({ departmentIds: [dept.id], stationIds: [] })).map(({ id, name }) => ({ id, name })),
  };
}
export type FocusScope = ReturnType<typeof focusScope>;
