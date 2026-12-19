import { Router } from 'express';
import { createHash, randomUUID } from 'node:crypto';
import type { NewsroomDatabase } from './db';
import { type AuthContext, loadRoles, requirePermission } from './auth';
import { stationInAccountScope } from './accountStationScope';
import { POLICIES } from './policy';
import { permissionChangeError, permissionListError } from './permissionChanges';
import { departmentsError, departmentsOf } from '../shared/departments';
import { stationGroupsOf, stationsOf } from '../shared/stations';
import { permissionTargetRestriction, type PermissionTarget, type PermissionsSnapshot } from '../shared/permissionsWorkspace';
import type { User } from '../types';
import type { CollectionName } from '../shared/collections';
import type { SyncService } from './sync';
import { BusinessWriteError } from './postgres/businessCommands';

function snapshot(db: NewsroomDatabase, auth: AuthContext): PermissionsSnapshot {
  const roles = loadRoles(db);
  const settings = db.getRow('settings', 'singleton')?.d;
  const departments = departmentsOf(settings);
  const users = db.listCollection('users').filter(r =>
    !r.d.deletedAt && (r.id === auth.user.id || stationInAccountScope(auth.user, r.d.stationId, settings))).map(r => {
    const u = r.d as User;
    // Permission preview needs principal identity, not private contact details.
    return { id: u.id, fullName: u.fullName, role: u.role, customRoleId: u.customRoleId, department: u.department,
      departmentId: u.departmentId, stationId: u.stationId, isActive: u.isActive,
      managedStationIds: u.managedStationIds, managedGroupIds: u.managedGroupIds, stationScopeIds: u.stationScopeIds,
      customPermissions: u.customPermissions, avatarUrl: u.avatarUrl, jobTitle: u.jobTitle, email: '', createdAt: u.createdAt } as User;
  });
  const version = createHash('sha256').update(JSON.stringify({ roles, departments, users, stations: stationsOf(settings), stationGroups: stationGroupsOf(settings) })).digest('hex');
  return { version, roles, departments, users };
}

type PermissionWorkspaceInput = { version?: unknown; kind?: unknown; id?: unknown; permissions?: unknown };

export function updatePermissionsWorkspace(db: NewsroomDatabase, auth: AuthContext, body: PermissionWorkspaceInput, ip?: string) {
  const fail: (status: number, message: string) => never = (status, message) => { throw new BusinessWriteError(status, message); };
  if (!auth.can('users.manage_roles_permissions')) fail(403, 'صلاحياتك لا تسمح بإدارة الصلاحيات');
  const current = snapshot(db, auth);
  if (typeof body?.version !== 'string' || body?.version !== current.version) fail(409, 'تغيّرت الصلاحيات أو العضويات؛ أعد تحميل النسخة الحالية وراجع تعديلاتك');
  const { kind, id, permissions } = body;
  if ((kind !== 'role' && kind !== 'department' && kind !== 'user') || typeof id !== 'string') fail(400, 'الجهة المحددة غير صالحة');
  const collection: CollectionName = kind === 'role' ? 'roles' : kind === 'user' ? 'users' : 'settings';
  const row = db.getRow(collection, kind === 'department' ? 'singleton' : id);
  if (!row) fail(404, 'السجل المطلوب غير موجود');
  const restriction = permissionTargetRestriction(auth.user, kind,
    kind === 'role' ? row!.d : undefined, kind === 'user' ? row!.d : undefined, db.getRow('settings', 'singleton')?.d);
  if (restriction) fail(403, restriction);
  // An existing scope-restriction denial stays valid; adding a new one is refused.
  const invalid = permissionListError(permissions, kind === 'department', kind === 'role', kind === 'user' ? row.d.customPermissions || [] : []);
  if (invalid) fail(400, invalid);
  let after = { ...row!.d };
  if (kind === 'department') {
    if (!current.departments.some(d => d.id === id)) fail(404, 'القسم غير موجود');
    after.departments = current.departments.map(d => d.id === id ? { ...d, permissionOverrides: permissions } : d);
    const invalidDepartments = departmentsError(after.departments, { previous: current.departments });
    if (invalidDepartments) fail(400, invalidDepartments);
  } else if (kind === 'role') after.permissions = permissions;
  else after.customPermissions = permissions;
  const input = { auth, collection, kind: 'update' as const, before: row!.d, after, list: (c: Parameters<NewsroomDatabase['listCollection']>[0]) => db.listCollection(c).map(r => r.d) };
  // User edits here write only customPermissions. Profile and membership changes
  // still go through usersPolicy and require their own authorization.
  const denied = kind === 'role' ? POLICIES.roles(input) : permissionChangeError(input);
  if (denied) fail(403, denied);
  db.recordHistory(collection, row!.id, row!.v, row!.d, auth.user.id, auth.user.fullName);
  db.writeRow(collection, row!.id, after, row!.p, auth.user.id);
  const auditId = `aud-${randomUUID()}`;
  const beforePermissions = kind === 'department' ? current.departments.find(d => d.id === id)?.permissionOverrides || [] :
    kind === 'role' ? row!.d.permissions : row!.d.customPermissions || [];
  db.writeRow('auditLogs', auditId, {
    id: auditId, userId: auth.user.id, userName: auth.user.fullName, userRole: auth.user.role,
    actionType: 'PERMISSIONS_UPDATED', targetEntity: kind === 'role' ? 'ROLE' : kind === 'user' ? 'USER' : 'DEPARTMENT', targetId: id, severity: 'SECURITY',
    details: JSON.stringify({ kind: kind as PermissionTarget, before: beforePermissions, after: permissions }),
    timestamp: new Date().toISOString(), ipAddress: ip || 'unknown',
  }, db.positionBounds('auditLogs').min - 1, auth.user.id);
  return snapshot(db, auth);
}

/** Dedicated writes never expose general settings-edit authority. */
export function permissionsWorkspaceRouter(db: NewsroomDatabase, sync: SyncService) {
  const router = Router();
  router.use(requirePermission('users.manage_roles_permissions'));
  router.get('/', (req, res) => res.json({ success: true, data: snapshot(db, req.auth!) }));
  router.put('/', async (req, res) => {
    const data = await sync.runBusiness(req.auth!, { kind: 'permissions', input: req.body ?? {} }, req.ip);
    res.json({ success: true, data });
  });
  return router;
}
