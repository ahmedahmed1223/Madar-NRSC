import { departmentOptionLabel, departmentsOf, findDepartmentId, type Department } from './departments';
import { stationsOf, type Station } from './stations';
import type { User } from '../types';

function hierarchy<T extends { id: string; name: string }>(
  entries: T[], id: string | undefined, parentOf: (entry: T) => string | undefined,
): string[] {
  const path: string[] = [];
  const seen = new Set<string>();
  while (id && !seen.has(id)) {
    seen.add(id);
    const entry = entries.find(item => item.id === id);
    if (!entry) break;
    path.unshift(entry.name);
    id = parentOf(entry);
  }
  return path;
}

export function assignmentLocationLabels(settings: { stations?: Station[]; departments?: Department[] }, users: readonly Pick<User, 'id' | 'fullName'>[] = []) {
  const stations = stationsOf(settings);
  const departments = departmentsOf(settings);
  const departmentPath = (id?: string) => hierarchy(departments, id, entry => entry.parentId);
  return {
    department: (id: string) => {
      const department = departments.find(item => item.id === id);
      return department ? departmentOptionLabel(department, departments, stations, users) : '';
    },
    user: (user: User) => [
      ...hierarchy(stations, user.stationId, entry => entry.parentStationId),
      ...departmentPath(findDepartmentId(user, departments)),
    ].join(' / '),
  };
}
