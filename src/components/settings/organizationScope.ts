import { departmentHead, departmentMemberStation, departmentStationIds, findDepartmentId, type Department } from '../../shared/departments';
import { stationChildrenIds, stationPlacementLabel, stationScope, type Station, type StationGroup } from '../../shared/stations';
import type { User } from '../../types';
import { stationManagerAssignments } from './StationManagers';

export type Unit = {
  id: string;
  entityId: string;
  label: string;
  parent?: string;
  kind: 'institution' | 'station' | 'group' | 'department' | 'shared';
  location: string;
  manager?: string;
  stationIds?: string[];
  members?: Set<string>;
};
export type Directory = { stations: Station[]; groups: StationGroup[]; departments: Department[]; users: User[] };

export function placement(person: User, { stations, departments }: Directory) {
  const id = findDepartmentId(person, departments);
  const department = departments.find(item => item.id === id);
  const site = department ? departmentMemberStation(person.stationId, department, departments) : person.stationId;
  const path: string[] = [];
  const seen = new Set<string>();
  let current = department;
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    path.unshift(current.name + (current.archived ? ' (مؤرشف)' : ''));
    const parent = current.parentId;
    current = parent ? departments.find(item => item.id === parent) : undefined;
  }
  const label = [site ? stationPlacementLabel(site, stations) : 'بلا محطة محددة', path.join(' / ') || 'بلا قسم محدد'].join(' · ');
  return { department, site, label };
}

/** Organizational responsibility only. Cooperation and permissions on individual records are separate. */
export function managerTree(directory: Directory, manager: User, descendants: boolean, now: number) {
  const { stations, groups } = directory;
  const active = directory.departments.filter(d => !d.archived);
  const people = directory.users.filter(user => user.isActive !== false && !user.deletedAt);
  const names = new Map(people.map(user => [user.id, user.fullName]));
  const directSites = new Set(stationManagerAssignments([manager]).keys());
  if (manager.role === 'GENERAL_MANAGER') {
    for (const group of groups) {
      if (manager.managedGroupIds?.includes(group.id)) group.stationIds.forEach(id => directSites.add(id));
    }
  }
  const sites = new Set(directSites);
  if (descendants) for (const site of directSites) {
    stationChildrenIds(stations, site).forEach(id => sites.add(id));
  }
  const allowed = manager.stationScopeIds == null ? null : stationScope(stations, manager, groups);
  const led = new Set(active.filter(d => departmentHead(d.id, [d], now) === manager.id).map(d => d.id));
  const included = new Set(led);
  const children = new Map<string, string[]>();
  for (const d of active) if (d.parentId) {
    const siblings = children.get(d.parentId) ?? [];
    siblings.push(d.id);
    children.set(d.parentId, siblings);
  }
  if (descendants) for (const id of included) {
    for (const child of children.get(id) ?? []) included.add(child);
  }
  const units = new Map<string, Unit>();
  const root: Unit = { id: 'institution', entityId: '', kind: 'institution', label: manager.fullName,
    location: descendants ? 'الهيكل التابع' : 'الإشراف المباشر', members: new Set() };
  units.set(root.id, root);
  const stationKey = (id: string) => 'station:' + id;
  const departmentKey = (site: string, id: string) => 'department:' + JSON.stringify([site, id]);
  const locations = new Map<string, string>();
  const candidates = people.map(person => ({ person, ...placement(person, directory) }));
  const scope = new Map(active.map(d => [d.id, departmentStationIds(d, directory.departments)]));
  const occupied = new Map<string, Set<string>>();
  for (const { department, site } of candidates) {
    const locations = occupied.get(site || '') ?? new Set<string>();
    let current = department;
    while (current && !locations.has(current.id)) {
      locations.add(current.id);
      const parent = current.parentId;
      current = parent ? active.find(d => d.id === parent) : undefined;
    }
    occupied.set(site || '', locations);
  }
  for (const site of [...stations.map(s => s.id), '']) {
    if (allowed && !allowed.has(site)) continue;
    const leadsSite = sites.has(site);
    const members = candidates.filter(item => (item.site || '') === site);
    const atSite = active.filter(d => {
      const valid = scope.get(d.id);
      if (valid && !valid.includes(site)) return false;
      if (!leadsSite && !included.has(d.id)) return false;
      // Shared departments are repeated only where assigned staff actually work.
      return !!valid || occupied.get(site)?.has(d.id) ||
        (!site && led.has(d.id) && ![...occupied.values()].some(ids => ids.has(d.id)));
    });
    if (!leadsSite && !atSite.length) continue;
    const station = stations.find(s => s.id === site);
    const siteId = stationKey(site);
    const siteLabel = station ? stationPlacementLabel(site, stations) : 'بلا محطة محددة';
    units.set(siteId, { id: siteId, entityId: site, kind: 'station', label: station?.name || siteLabel,
      location: !leadsSite ? 'موقع القسم' : directSites.has(site) ? 'إشراف على الموقع' : 'موقع تابع',
      parent: root.id, members: new Set() });
    for (const d of atSite) {
      const id = departmentKey(site, d.id);
      const head = departmentHead(d.id, active, now);
      const relation = led.has(d.id) ? 'رئاسة مباشرة' : head === manager.id ? 'إشراف موروث' : 'قسم تابع';
      units.set(id, { id, entityId: d.id, kind: 'department', label: d.name, location: siteLabel + ' · ' + relation,
        manager: head ? names.get(head) : undefined, members: new Set(),
        parent: d.parentId && atSite.some(other => other.id === d.parentId) ? departmentKey(site, d.parentId) : siteId });
    }
    for (const { person, department } of members) {
      if (person.id === manager.id) continue;
      const id = department && departmentKey(site, department.id);
      if (id && units.has(id)) locations.set(person.id, id);
      else if (leadsSite) locations.set(person.id, siteId);
    }
  }
  for (const station of stations) {
    const unit = units.get(stationKey(station.id));
    const parent = station.parentStationId && stationKey(station.parentStationId);
    if (unit && parent && units.has(parent)) unit.parent = parent;
  }
  for (const [person, id] of locations) {
    let unit = units.get(id);
    while (unit?.members && !unit.members.has(person)) {
      unit.members.add(person);
      unit = unit.parent ? units.get(unit.parent) : undefined;
    }
  }
  return { units: [...units.values()], locations };
}
