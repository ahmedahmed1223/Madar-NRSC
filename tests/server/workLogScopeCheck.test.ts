import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const path = '/api/v1/work-log/scope-check';
const pair = { managerId: 'usr-3', employeeId: 'usr-5' };

async function fixture() {
  const server = await createTestServer();
  const { app, db } = server;
  const settings = db.getRow('settings', 'singleton')!;
  const departments = [
    { id: 'desk', name: 'التحرير', headUserId: pair.managerId, stationIds: ['gaza', 'beirut'] },
    { id: 'field', name: 'الميدان', parentId: 'desk', stationIds: ['gaza'] },
    { id: 'child', name: 'المونتاج', parentId: 'desk', headUserId: 'usr-4' },
    { id: 'deep', name: 'الإخراج', parentId: 'child', headUserId: 'usr-4' },
    { id: 'old', name: 'قديم', archived: true },
  ];
  const configure = (changes = {}) =>
    db.writeRow('settings', settings.id, { ...settings.d, departments, ...changes }, settings.p, null);
  const update = (id: string, changes: object) => {
    const row = db.getRow('users', id)!;
    db.writeRow('users', id, { ...row.d, ...changes }, row.p, null);
  };
  configure();
  update(pair.managerId, { stationId: 'gaza', departmentId: 'desk', customPermissions: ['tasks.view'] });
  update(pair.employeeId, { stationId: 'gaza', departmentId: 'field', customPermissions: ['tasks.view'] });
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const check = async (result: string, params = pair) => {
    const response = await admin.get(path).query(params).expect(200).expect('Cache-Control', 'no-store');
    expect(response.body).toEqual({ result, reason: expect.stringMatching(/[ء-ي]/) });
  };
  return { ...server, admin, configure, update, check };
}

it('checks a prospective review using current membership, inherited head and effective station without changing any work', async () => {
  const f = await fixture();
  try {
    const rev = f.db.currentRev();
    await f.check('review');
    expect(f.db.currentRev()).toBe(rev);
    await f.check('self', { ...pair, employeeId: pair.managerId });
    f.update(pair.employeeId, { stationId: null });
    await f.check('review');
    f.update(pair.employeeId, { stationId: 'beirut' });
    await f.check('station-mismatch');
    f.update(pair.employeeId, { departmentId: 'old' });
    await f.check('no-department');
    f.update(pair.employeeId, { departmentId: 'missing' });
    await f.check('no-department');
  } finally { f.close(); }
});

it('distinguishes delegated child review from seeing only approved work and stops at an independent grandchild', async () => {
  const f = await fixture();
  try {
    f.update(pair.employeeId, { departmentId: 'child' });
    await f.check('outside');
    const flags = ['tasks.view', 'workLog.view_child_approved'];
    f.update(pair.managerId, { customPermissions: flags });
    await f.check('approved-only');
    f.update(pair.managerId, { customPermissions: [...flags, 'workLog.edit_child'] });
    await f.check('restricted');
    f.update(pair.managerId, { customPermissions: [...flags, 'workLog.approve_child'] });
    await f.check('review');
    f.update(pair.employeeId, { departmentId: 'deep' });
    await f.check('outside');
  } finally { f.close(); }
});

it('uses the selected manager’s current permissions, station restriction and module policy', async () => {
  const f = await fixture();
  try {
    f.update(pair.managerId, { customPermissions: ['!tasks.view'] });
    await f.check('no-access');
    f.update(pair.managerId, { role: 'STATION_MANAGER', customPermissions: ['tasks.view'], stationScopeIds: ['gaza'] });
    f.update(pair.employeeId, { departmentId: 'child', stationId: 'beirut' });
    await f.check('restricted');
    f.update(pair.managerId, { stationScopeIds: ['gaza', 'beirut'] });
    await f.check('review');
    f.configure({ moduleAccess: { tasks: { mode: 'everyone',
      scopes: [{ stationId: 'beirut', mode: 'selected', audiences: [{ userIds: [pair.employeeId] }] }] } } });
    await f.check('module');
  } finally { f.close(); }
});

it('requires settings and users access and hides inaccessible or inactive accounts behind one response', async () => {
  const f = await fixture();
  try {
    const caller = 'usr-2';
    const agent = await loginAgent(f.app, 'editor@akhbar.tv');
    const check = (params = pair) => agent.get(path).query(params).expect('Cache-Control', 'no-store');
    for (const customPermissions of [['system.settings', '!users.view'], ['users.view', '!system.settings']]) {
      f.update(caller, { customPermissions });
      await check().expect(403);
    }
    const role = f.db.listCollection('roles').find(row => row.d.roleCode === 'EDITOR')!;
    const setScreens = (screens: string[]) => f.db.writeRow('roles', role.id, { ...role.d, screens }, role.p, null);
    f.update(caller, { customPermissions: ['users.view', 'system.settings', '!tasks.view'], stationId: 'gaza', stationScopeIds: ['gaza'] });
    setScreens(['settings']);
    await check().expect(403);
    setScreens(['settings', 'users']);
    await check().expect(200);
    const missing = (await check({ ...pair, managerId: 'unknown' }).expect(404)).body;
    f.update(pair.managerId, { stationId: 'beirut' });
    expect((await check().expect(404)).body).toEqual(missing);
    f.update(pair.managerId, { stationId: 'gaza' });
    for (const change of [{ stationId: 'beirut' }, { stationId: 'gaza', isActive: false }, { isActive: true, deletedAt: new Date().toISOString() }]) {
      f.update(pair.employeeId, change);
      expect((await check().expect(404)).body).toEqual(missing);
    }
    await f.admin.get(path).query({ ...pair, employeeId: [pair.employeeId, 'usr-4'] }).expect(400);
  } finally { f.close(); }
});
