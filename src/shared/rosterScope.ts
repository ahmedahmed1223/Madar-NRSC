import { assignedWorkOnly } from './assignedWork';
import { departmentStationIds, departmentWorkScope, departmentsOf, findDepartmentId, type Department } from './departments';
import { hasStationScopeRestriction, stationGroupsOf, stationScope, stationsOf, type Station, type StationGroup } from './stations';
import type { User } from '../types';

type Settings = { departments?: Department[]; stations?: Station[]; stationGroups?: StationGroup[] } | null | undefined;
type Member = Pick<User, 'id' | 'departmentId' | 'department' | 'stationId' | 'isActive' | 'deletedAt'>;

/** Resolve the roster a manager can change. Employee status is checked only for a new assignment. */
export function rosterScope(actor: User, can: (permission: string) => boolean, settings: Settings) {
  const departments = departmentsOf(settings);
  const leadership = departmentWorkScope(actor.id, departments);
  const restricted = hasStationScopeRestriction(actor);
  const unrestricted = !restricted && (actor.role === 'SUPER_ADMIN' || can('system.settings'));
  const hasRosterRole = can('roster.manage') || unrestricted;
  const restrictedWork = assignedWorkOnly(can);
  const stations = stationScope(stationsOf(settings), actor, stationGroupsOf(settings));
  const canManageDepartment = (id: string) => {
    const department = departments.find(item => item.id === id && !item.archived);
    if (!department || restrictedWork) return false;
    const scope = departmentStationIds(department, departments);
    return (unrestricted || !scope || scope.some(station => stations.has(station))) &&
      (hasRosterRole || leadership.led.some(led => led.id === id));
  };
  return {
    canManageDepartment,
    canManageMember(id: string, member: Member | undefined, adding = true) {
      if (!canManageDepartment(id)) return false;
      if (!member) return !adding && unrestricted;
      if (adding && (member.isActive === false || member.deletedAt)) return false;
      const department = departments.find(item => item.id === id)!;
      const scope = departmentStationIds(department, departments);
      if (scope && (!member.stationId || !scope.includes(member.stationId))) return false;
      if (!unrestricted && (member.stationId ? !stations.has(member.stationId) : restricted)) return false;
      return hasRosterRole || findDepartmentId(member, departments) === id;
    },
  };
}
