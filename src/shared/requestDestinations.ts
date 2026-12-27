import {
  DEPARTMENT_IDS, REQUEST_DESKS, departmentStationIds, departmentsAtStation, findDepartmentId,
  type Department,
} from './departments';
import { hasStationScopeRestriction, stationGroupsOf, stationsOf, stationScope, type Station, type StationGroup } from './stations';
import { supportTrack } from './trackSupport';
import type { User } from '../types';

type RequestKind = { id: string; departmentId: string };

// Only installations predating the specialty setting need these labels. Never guess
// from a substring, a user's display name or the order of departments in settings.
const normalizeLabel = (value: string) => value.normalize('NFC')
  .replace(/[\u064B-\u065F\u0670ـ]/g, '').replace(/[أإآ]/g, 'ا')
  .replace(/[-–—/()،]+/g, ' ').replace(/\s+/g, ' ').trim().replace(/^قسم /, '').replace(/^ال/, '');
const legacyLabels = new Map(REQUEST_DESKS.map(desk => [normalizeLabel(desk.name), desk.id]));
for (const [id, names] of Object.entries({
  graphics: ['جرافيك', 'جرافيكس', 'جرافيك وشارات'], monitoring: ['رصد', 'رصد ومتابعة'],
  archive: ['أرشيف'], field: ['مراسلون', 'مراسلين', 'تغطية ميدانية'], studio: ['استوديو'],
})) for (const name of names) legacyLabels.set(normalizeLabel(name), id);

/** Match the specialty, never a recipient. Reading and handling still use the actual department id. */
export function requestDeskId(department: Department, departments: readonly Department[], stations: readonly Station[]): string | undefined {
  if (department.requestDeskId) return department.requestDeskId;
  if (department.workLogType && department.workLogType !== 'general') return department.workLogType;
  if (DEPARTMENT_IDS.includes(department.id)) return department.id;
  const location = departmentStationIds(department, departments);
  if (!location?.length) return undefined;
  const name = normalizeLabel(department.name);
  const direct = legacyLabels.get(name);
  if (direct || location.length !== 1) return direct;
  const station = stations.find(item => item.id === location[0]);
  if (!station) return undefined;
  const locationName = normalizeLabel(station.name);
  for (const suffix of [' ال' + locationName, ' ' + locationName]) {
    if (name.endsWith(suffix)) return legacyLabels.get(name.slice(0, -suffix.length).replace(/ (?:في |ب)?(?:محطة|نقطة)$/, ''));
  }
  return undefined;
}

/** A local execution team takes precedence over a shared default. Ties require a choice. */
export function requestDepartments(type: RequestKind, stationId: string | undefined, departments: readonly Department[], stations: readonly Station[]): Department[] {
  const available = departmentsAtStation(stationId, departments);
  if (type.id === 'GENERAL') return available;
  const matching = available.filter(d => requestDeskId(d, departments, stations) === type.departmentId);
  const scoped = matching.filter(d => departmentStationIds(d, departments)?.length);
  const local = scoped.filter(d => departmentStationIds(d, departments)?.length === 1);
  if (stationId && scoped.length) return local.length ? local : scoped;
  return matching.filter(d => !departmentStationIds(d, departments));
}

/** Re-resolve against current settings at creation. Never reroute a saved request on edit. */
export function resolveRequestDesk(type: RequestKind, stationId: string | undefined, departments: readonly Department[], stations: readonly Station[], selected?: string): string | undefined {
  if (type.id === 'GENERAL') return selected;
  if (supportTrack(type.id)) return type.departmentId;
  const options = requestDepartments(type, stationId, departments, stations);
  if (selected && options.some(d => d.id === selected)) return selected;
  // Older clients sent a built-in desk even for a station with a custom department.
  if (selected && !DEPARTMENT_IDS.includes(selected)) return undefined;
  return options.length === 1 ? options[0].id : undefined;
}

/** Intersect visible, eligible accounts with the actual station, never an adjacent linked station. */
export function requestRecipientMatches(user: User, departmentId: string, stationId: string | undefined,
  departments: readonly Department[], settings: { stations?: Station[]; stationGroups?: StationGroup[] }): boolean {
  if (user.isActive === false || user.deletedAt || findDepartmentId(user, departments) !== departmentId) return false;
  if (!stationId) return true;
  if (user.stationId && user.stationId !== stationId) return false;
  return !hasStationScopeRestriction(user) || stationScope(stationsOf(settings), user, stationGroupsOf(settings)).has(stationId);
}
