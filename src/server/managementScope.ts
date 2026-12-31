import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { CollectionName, EntityRow } from '../shared/collections';
import { assignedWorkOnly } from '../shared/assignedWork';
import { managementAccess, type ManagementSource, type ManagementQuery } from '../shared/managementReports';
import { stationsOf, stationGroupsOf, hasStationScopeRestriction, stationScope } from '../shared/stations';
import { departmentsOf, findDepartmentId, departmentOptionLabel, departmentsAtStation } from '../shared/departments';
import { canReadUsageReport } from '../shared/userUsageReport';
import { reportOversight } from './reportOversight';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';
import { canOpenScreen } from '../shared/screens';
import { findUserRole, resolvePermission } from '../shared/rbac';
import { rosterScope } from '../shared/rosterScope';
import { workLogDepartments, canManageWorkLogScope } from '../shared/workLogScope';
import { assignmentScope } from '../shared/assignmentScope';

export function managementAllowed(db: NewsroomDatabase, auth: AuthContext) {
  const { can, user } = auth;
  if (
    !user.isActive ||
    user.deletedAt ||
    !managementAccess(can) ||
    assignedWorkOnly(can) ||
    !moduleAllowed(auth, 'reports') ||
    !canOpenScreen('reports', findUserRole(user, auth.roles), can, user.role === 'SUPER_ADMIN')
  )
    return false;
  if (can('reports.view_admin')) return true;
  // Compatibility for old export roles is conditional on there being no explicit denial.
  const source = resolvePermission(
    user,
    'reports.view_admin',
    auth.roles,
    departmentsOf(db.getRow('settings', 'singleton')?.d),
  ).source;
  return source === 'none';
}
export function reportEnabled(db: NewsroomDatabase, auth: AuthContext, source: ManagementSource) {
  const { can, user } = auth;
  if (!managementAllowed(db, auth)) return false;
  const rule = reportOversight(db, auth, source);
  if (rule && !rule.active) return false;
  switch (source) {
    case 'usage':
      return rule ? can('users.view') : canReadUsageReport(user, can);
    case 'graphics':
      return can('audit.view') && ['cg.view', 'cg.edit', 'cg.air', 'system.settings'].some(can);
    case 'tasks':
      return can('tasks.view') || can('cards.view');
    case 'roster': {
      const settings = db.getRow('settings', 'singleton')?.d;
      if (!moduleAllowed(auth, 'planning')) return false;
      if (rule) return can('users.view');
      const scope = rosterScope(user, can, settings);
      return (
        canOpenScreen('roster', findUserRole(user, auth.roles), can, user.role === 'SUPER_ADMIN') &&
        departmentsOf(settings).some((d) => scope.canManageDepartment(d.id))
      );
    }
    case 'workLog': {
      const settings = db.getRow('settings', 'singleton')?.d;
      return can('workLog.view') && (!!rule || workLogDepartments(auth, departmentsOf(settings), settings).length > 0);
    }
    case 'production':
      return ['news.view', 'rundown.view', 'episodes.view', 'bulletins.view'].some(can);
  }
}
export function reportBoundaries(db: NewsroomDatabase, auth: AuthContext, source: ManagementSource) {
  const settings = db.getRow('settings', 'singleton')?.d;
  const all = stationsOf(settings),
    teams = departmentsOf(settings);
  const oversight = reportOversight(db, auth, source);
  const permitted = stationScope(all, auth.user, stationGroupsOf(settings));
  const across =
    !hasStationScopeRestriction(auth.user) &&
    (['SUPER_ADMIN', 'ADMIN'].includes(auth.user.role) || auth.can('workload.view_all'));
  const targets = source === 'graphics' ? assignmentScope(auth.user, settings).stations : null;
  const roster = !oversight && source === 'roster' ? rosterScope(auth.user, auth.can, settings) : null;
  const allowTeam = (stationId: string, departmentId: string) => {
    if (oversight) return oversight.allows(stationId, departmentId);
    if (roster)
      return (
        roster.canManageDepartment(departmentId) &&
        (permitted.has(stationId) ||
          (!hasStationScopeRestriction(auth.user) && (auth.user.role === 'SUPER_ADMIN' || auth.can('system.settings'))))
      );
    if (source === 'workLog') return canManageWorkLogScope(auth, { stationId, departmentId }, teams, settings);
    return true;
  };
  const stations = all.filter(
    (s) =>
      moduleAllowed(auth, 'reports', s.id) &&
      (!targets || (targets.has(s.id) && moduleAllowed(auth, 'news', s.id))) &&
      (oversight ? oversight.stations.includes(s.id) : across || permitted.has(s.id)) &&
      (!['roster', 'workLog'].includes(source) || departmentsAtStation(s.id, teams).some((d) => allowTeam(s.id, d.id))),
  );
  const ids = new Set(stations.map((s) => s.id));
  const departments = teams.filter(
    (d) =>
      !d.archived &&
      (!oversight?.departments.length || oversight.departments.includes(d.id)) &&
      stations.some((s) => allowTeam(s.id, d.id) && departmentsAtStation(s.id, teams).some((t) => t.id === d.id)),
  );
  const named = auth.can('users.view') && (source !== 'graphics' || auth.can('audit.view_all'));
  const employees = named
    ? db
        .listCollection('users', { limit: 5001 })
        .map((r) => r.d)
        .filter(
          (u) =>
            u &&
            !u.deletedAt &&
            (u.isActive || source === 'usage') &&
            (ids.has(u.stationId) || (source === 'usage' && across && !oversight && !u.stationId)) &&
            ((source === 'usage' && oversight) || canRead(auth, 'users', u)) &&
            allowTeam(u.stationId, findDepartmentId(u, teams) || '') &&
            (!roster || roster.canManageMember(findDepartmentId(u, teams) || '', u)) &&
            (auth.user.role === 'SUPER_ADMIN' || u.id === auth.user.id || !['ADMIN', 'SUPER_ADMIN'].includes(u.role)),
        )
        .map((u) => ({ id: String(u.id), name: String(u.fullName) }))
    : [];
  const canExport =
    auth.can('reports.export') &&
    (!oversight || oversight.exportable) &&
    (source !== 'workLog' || auth.can('workLog.export'));
  return {
    stations: stations.map(({ id, name }) => ({ id, name })),
    employees,
    oversight: oversight ?? undefined,
    canExport,
    departments: departments.map((d) => ({ id: d.id, name: departmentOptionLabel(d, departments, stations, []) })),
  };
}

/** Stable keyset pages, including ties, with a visible partial-data guard. */
export function reportPageReader(db: NewsroomDatabase, limit = 100000) {
  let partial = false;
  function* read(collection: CollectionName, scope?: { candidateStations?: readonly string[]; employeeId?: string }): IterableIterator<EntityRow> {
    let after: { position: number; id: string } | null = null;
    for (let remaining = limit; remaining > 0; ) {
      const size = Math.min(remaining, 400);
      const page = db.listCollectionPageAfter(collection, after, size + 1, scope);
      for (const item of page.slice(0, size)) if (item.d && !item.d.deletedAt) yield item;
      if (page.length <= size) return;
      const last = page[size - 1];
      after = { position: last.p, id: last.id };
      remaining -= size;
      if (!remaining) partial = true;
    }
  }
  return {
    read,
    get partial() {
      return partial;
    },
  };
}
export function acceptsRow(q: ManagementQuery, station?: string, department?: string, employee?: string) {
  return (
    !!station &&
    q.stations.includes(station) &&
    (!q.department || q.department === department) &&
    (!q.employee || q.employee === employee) &&
    (!q.oversight || q.oversight.allows(station, department))
  );
}
