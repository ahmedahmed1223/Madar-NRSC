import { expect, it } from 'vitest';
import { permissionListError } from '../../src/server/permissionChanges';
import { seedDatabase } from '../../src/server/seed';
import { DEFAULT_ROLE_DEFINITIONS, evaluatePermission, ROLE_PERMISSIONS } from '../../src/shared/rbac';
import type { UserRole } from '../../src/types';
import { createTestServer, loginAgent } from '../helpers';

const code = 'workLog.delete_duplicate';
const roles = DEFAULT_ROLE_DEFINITIONS;
const canDelete = (role: UserRole, customPermissions: string[] = []) =>
  evaluatePermission({ role, customPermissions, isActive: true }, code, roles);

it('requires an authorised role or account and current visibility, independent of legacy work-log actions', () => {
  expect(ROLE_PERMISSIONS.filter(item => item.code === code)).toHaveLength(1);
  expect(permissionListError([code], false, true)).toBeNull();
  expect(permissionListError([code], true)).toBeTruthy();
  expect(permissionListError(['!' + code])).toBeNull();
  expect(roles.filter(role => role.permissions.includes(code)).map(role => role.roleCode).sort())
    .toEqual(['ADMIN', 'SUPER_ADMIN']);
  expect(canDelete('SUPER_ADMIN')).toBe(true);
  expect(canDelete('ADMIN')).toBe(true);
  expect(canDelete('ADMIN', ['!' + code])).toBe(false);
  expect(canDelete('ADMIN', ['!workLog.view'])).toBe(false);
  expect(canDelete('ADMIN', ['!tasks.view'])).toBe(false);
  expect(canDelete('EDITOR', ['tasks.view', 'workLog.manage', 'workLog.approve', 'workLog.correct'])).toBe(false);
  expect(canDelete('EDITOR', ['tasks.view', code])).toBe(true);
  expect(canDelete('EDITOR', ['tasks.view', '!workLog.view', code])).toBe(false);
  expect(evaluatePermission({ role: 'ADMIN', isActive: false }, code, roles)).toBe(false);
});

it('grants only existing administrator system roles on upgrade and respects later revocation', async () => {
  const { db, config, close } = await createTestServer();
  try {
    const admin = db.getRow('roles', 'role-admin')!;
    const legacy = admin.d.permissions.filter((key: string) => key !== code);
    const reset = () => db.writeRow('roles', admin.id, { ...admin.d, permissions: legacy }, admin.p, null);
    reset();
    db.writeRow('roles', 'custom-desk', { ...admin.d, id: 'custom-desk', roleCode: 'CUSTOM_DESK',
      isSystemRole: false, permissions: legacy }, 100, null);
    db.setMeta('perm_grant:' + code, '0');
    await seedDatabase(db, config);
    expect(db.getRow('roles', admin.id)!.d.permissions).toEqual([...legacy, code]);
    expect(db.getRow('roles', 'custom-desk')!.d.permissions).toEqual(legacy);
    expect(db.getRow('roles', 'role-editor')!.d.permissions).not.toContain(code);
    reset();
    await seedDatabase(db, config);
    expect(db.getRow('roles', admin.id)!.d.permissions).toEqual(legacy);
    expect(evaluatePermission({ role: 'ADMIN', isActive: true }, code, [db.getRow('roles', admin.id)!.d])).toBe(false);
  } finally { close(); }
});

it('updates the signed-in manager when the role or account switch changes', async () => {
  const { db, app, close } = await createTestServer();
  try {
    const manager = db.getRow('users', 'usr-2')!;
    db.writeRow('users', manager.id, { ...manager.d, role: 'ADMIN' }, manager.p, null);
    const root = await loginAgent(app, 'admin@akhbar.tv');
    const session = await loginAgent(app, manager.d.email);
    const granted = async () => (await session.get('/api/v1/auth/me').expect(200)).body.permissions.includes(code);
    const policy = '/api/v1/admin/permissions';
    const update = async (kind: 'user' | 'role', permissions: string[]) => {
      const { version } = (await root.get(policy).expect(200)).body.data;
      await root.put(policy).set('X-NRCS-Client', 'web').send({
        version, kind, id: kind === 'user' ? manager.id : 'role-admin', permissions,
      }).expect(200);
    };
    expect(await granted()).toBe(true);
    await update('user', ['!' + code]);
    expect(await granted()).toBe(false);
    await update('user', []);
    expect(await granted()).toBe(true);
    await update('role', db.getRow('roles', 'role-admin')!.d.permissions.filter((p: string) => p !== code));
    expect(await granted()).toBe(false);
    await update('user', [code]);
    expect(await granted()).toBe(true);
  } finally { close(); }
});

it('gates duplicate recycle viewing and restoration independently of deletion and legacy implied actions',()=>{
  const view='workLog.view_duplicate_trash',restore='workLog.restore_duplicate';
  for(const permission of [view,restore]){
    expect(ROLE_PERMISSIONS.filter(item=>item.code===permission)).toHaveLength(1);
    expect(permissionListError([permission],true)).toBeTruthy();
    expect(roles.filter(role=>role.permissions.includes(permission)).map(r=>r.roleCode).sort()).toEqual(['ADMIN','SUPER_ADMIN']);
  }
  const allowed=(permission:string,customPermissions:string[])=>evaluatePermission({role:'EDITOR',customPermissions,isActive:true},permission,roles);
  expect(allowed(view,['tasks.view',code])).toBe(false);
  expect(allowed(restore,['tasks.view',restore])).toBe(false);
  expect(allowed(view,['tasks.view',view])).toBe(true);
  expect(allowed(restore,['tasks.view',view,restore])).toBe(true);
  expect(allowed(restore,['tasks.view',view,restore,'!workLog.view'])).toBe(false);
});
