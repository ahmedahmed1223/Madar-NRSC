import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { departmentGrantAllowed, ROLE_PERMISSIONS } from '../../src/shared/rbac';
import { permissionListError } from '../../src/server/permissionChanges';
import { recordCgWork } from '../../src/server/cgWorkLog';

const api = '/api/v1/work-log';
const permissions = '/api/v1/admin/permissions';
const headers = { 'X-NRCS-Client': 'web' };
const actions = ['workLog.view', 'workLog.approve', 'workLog.return', 'workLog.correct', 'workLog.export'];

it('keeps both new HR actions and duplicate recovery out of inherited department grants', () => {
  for (const action of ['hr.view','hr.approve','hr.attachments_view','workLog.delete_duplicate','workLog.view_duplicate_trash','workLog.restore_duplicate']) expect(departmentGrantAllowed(action)).toBe(false);
});

it('keeps the five account overrides out of role and department grants', () => {
  expect(ROLE_PERMISSIONS.filter(p => actions.includes(p.code))).toEqual([]);
  expect(ROLE_PERMISSIONS.some(p => p.code === 'workLog.manage')).toBe(true);
  for (const action of actions) {
    expect(departmentGrantAllowed(action)).toBe(false);
    expect(permissionListError([action])).toBeNull();
    expect(permissionListError([action], false, true)).toBeTruthy();
    expect(permissionListError(['!' + action], true)).toBeTruthy();
  }
});

async function fixture() {
  const server = await createTestServer();
  const { db, app } = server;
  const settings = db.getRow('settings', 'singleton')!;
  const head = db.getRow('users', 'usr-3')!;
  const employee = db.getRow('users', 'usr-5')!;
  db.writeRow('settings', settings.id, { ...settings.d, departments: [
    { id: 'desk', name: 'التحرير', stationIds: ['gaza', 'beirut'], headUserId: head.id },
    { id: 'other', name: 'المونتاج', stationIds: ['gaza'], headUserId: 'usr-4' },
  ] }, settings.p, null);
  for (const row of [head, employee]) {
    db.writeRow('users', row.id, { ...row.d, departmentId: 'desk', stationId: 'gaza',
      stationScopeIds: ['gaza'], customPermissions: ['tasks.view'] }, row.p, null);
  }
  const entry = (id: string, scope = {}) => db.writeRow('workLogEntries', id, {
    id, departmentId: 'desk', stationId: 'gaza', employeeId: employee.id, employeeName: employee.d.fullName,
    status: 'pending', workDate: '2026-12-08', createdAt: '2026-12-08T10:00:00Z', templateId: 'article',
    templateSnapshot: { id: 'article', title: 'تحرير', reviewRequired: true,
      fields: [{ id: 'title', kind: 'text', label: 'النص' }] }, values: { title: id }, ...scope,
  }, 0, null);
  const first = entry('first');
  entry('second', { recordedById: head.id });
  entry('other-department', { departmentId: 'other' });
  entry('other-station', { stationId: 'beirut' });
  entry('mine', { employeeId: head.id });
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const supervisor = await loginAgent(app, head.d.email);
  const staff = await loginAgent(app, employee.d.email);
  const policy = async (rules: string[], id = head.id) => {
    const { body } = await admin.get(permissions).expect(200);
    await admin.put(permissions).set(headers).send({ version: body.data.version, kind: 'user', id,
      permissions: ['tasks.view', ...rules] }).expect(200);
  };
  const review = (status: string, id = 'first') => supervisor.post(api + '/entries/' + id + '/review')
    .set(headers).send({ status, note: 'مراجعة مسجلة' });
  const excel = (agent = supervisor) => agent.post(api + '/report/excel').set(headers).send({ filters: {} });
  return { ...server, first, head, employee, supervisor, staff, review, excel, policy };
}

it('opens eligible graphics work from the mixed review queue and keeps the approved task accessible without granting new decisions', async () => {
  const f = await fixture();
  try {
    const work = { mode: 'manual' as const, urgentThreshold: 1, tickerCounts: true };
    const day = new Date('2026-12-08T12:00:00Z');
    const employee = f.db.getRow('users', f.employee.id)!.d;
    recordCgWork(f.db, employee, 'gaza', '/urgent/manual', 'show', { itemId: 'one' }, { sceneConfirmed: true }, day, work);
    recordCgWork(f.db, employee, 'gaza', '/bulletins/editor', 'update', {}, { id: 'graphic' }, day, work);
    const tasks = f.db.listCollection('tasks').filter(row => row.d.cgOrigin);
    expect(tasks).toHaveLength(2);
    const rows = async (query: object) => (await f.supervisor.get(api + '/rows').query({view: 'reports', ...query}).expect(200)).body;
    const queue = () => rows({review: '1', status: 'pending'});
    const pending = await queue();
    expect(pending.pending).toBe(4);
    expect(pending.items).toHaveLength(4);
    for (const task of tasks) {
      expect(pending.items).toContainEqual(expect.objectContaining({
        kind: task.d.cgOrigin, status: 'pending', linkable: true,
        reviewSource: { kind: task.d.cgOrigin, id: task.id },
      }));
      expect(f.db.getRow('tasks', task.id)!.v).toBe(task.v);
    }
    expect((await f.staff.get(api + '/rows?view=personal&review=1').expect(200)).body.items).toEqual([]);
    await f.policy(['!workLog.approve', 'workLog.return']);
    expect((await queue()).items.map(r => r.kind)).toEqual(['manual', 'manual']);
    expect((await queue()).pending).toBe(2);
    await f.policy([]);
    const task = tasks.find(item => item.d.cgOrigin === 'cgDaily')!;
    await f.supervisor.post('/api/v1/cg/work-review/' + task.id + '/approve').set(headers).send({ version: task.v }).expect(200);
    expect((await queue()).pending).toBe(3);
    expect((await rows({kind: 'cgDaily'})).items).toMatchObject([{
      status: 'approved', linkable: true, completion: {source: {kind: 'cgDaily', id: task.id}},
    }]);
    const completed = f.db.getRow('tasks', task.id)!;
    f.db.writeRow('tasks', task.id, { ...completed.d, deletedAt: day.toISOString() }, completed.p, null);
    const archived = await rows({kind: 'cgDaily'});
    expect(archived.items).toMatchObject([{status:'approved', linkable: false}]);
    expect(JSON.stringify(archived.items)).not.toContain(task.id);
  } finally { f.close(); }
});

it('preserves a legacy role and separates a multi-station department head from a single-station manager', async () => {
  const f = await fixture();
  try {
    const head = f.db.getRow('users', f.head.id)!;
    const manager = f.db.getRow('users', 'usr-4')!;
    const role = { id: 'legacy-worklog', roleCode: 'LEGACY_WORKLOG', name: 'تحرير', isSystemRole: false,
      permissions: ['tasks.view', 'workLog.manage'] };
    f.db.writeRow('roles', role.id, role, 0, null);
    f.db.writeRow('users', head.id, { ...head.d, stationScopeIds: ['gaza', 'beirut'],
      customRoleId: role.id, customPermissions: [] }, head.p, null);
    f.db.writeRow('users', manager.id, { ...manager.d, role: 'STATION_MANAGER', stationId: 'gaza',
      stationScopeIds: ['gaza'], customPermissions: ['tasks.view', '!workLog.return'] }, manager.p, null);
    const station = await loginAgent(f.app, manager.d.email);
    const rows = async (agent: typeof station) => (await agent.get(api + '/rows?view=reports').expect(200))
      .body.items.map(item => item.entry.id).sort();
    expect(await rows(f.supervisor)).toEqual(['first', 'mine', 'other-station', 'second']);
    expect(await rows(station)).toEqual(['first', 'mine', 'other-department', 'second']);
    await f.review('approved', 'other-department').expect(404);
    const decide = (id: string, status: string) => station.post(api + '/entries/' + id + '/review')
      .set(headers).send({ status, note: 'مراجعة مسجلة' });
    await decide('other-station', 'approved').expect(404);
    await decide('first', 'returned').expect(403);
    await f.review('returned', 'first').expect(200);
    await f.review('approved', 'other-station').expect(200);
    await decide('other-department', 'approved').expect(200);
  } finally { f.close(); }
});

it('keeps the inherited scope and separates approval, return, correction and export during an existing session', async () => {
  const f = await fixture();
  try {
    const rows = () => f.supervisor.get(api + '/rows?view=reports&entryId=first').expect(200);
    expect((await rows()).body.items[0].entry).toMatchObject({ canApprove: true, canReturn: true, canCorrect: true });
    expect((await f.supervisor.get(api + '?metadataOnly=1')).body.canExport).toBe(true);
    await f.policy(['!workLog.approve', 'workLog.return', '!workLog.correct', '!workLog.export']);
    expect((await rows()).body.items[0].entry).toMatchObject({ canApprove: false, canReturn: true, canReview: true, canCorrect: false });
    await f.review('approved').expect(403);
    await f.supervisor.get(api + '/entries/first/correction').expect(404);
    await f.supervisor.patch(api + '/entries/first/correction').set(headers)
      .send({ version: f.first.v, reason: 'تصحيح', values: { title: 'تعديل' } }).expect(404);
    await f.supervisor.patch(api + '/entries/second').set(headers)
      .send({ version: f.db.getRow('workLogEntries', 'second')!.v, values: { title: 'تعديل بديل' } }).expect(404);
    expect(f.db.getRow('workLogEntries', 'first')!.v).toBe(f.first.v);
    await f.excel().expect(403);
    await f.review('returned').expect(200);
    await f.policy(['workLog.approve', '!workLog.return', 'workLog.export']);
    await f.review('returned', 'second').expect(403);
    await f.review('approved', 'second').expect(200);
    await f.excel().expect(200);
    await f.policy([]);
    await f.supervisor.get(api + '/entries/first/correction').expect(200);
    expect((await rows()).body.items[0].entry.canCorrect).toBe(true);
  } finally { f.close(); }
});

it('hides supervised work while retaining personal entries, and never turns an action grant into management scope', async () => {
  const f = await fixture();
  try {
    await f.policy(['!workLog.view', ...actions.slice(1)]);
    const hidden = (await f.supervisor.get(api).expect(200)).body;
    expect(hidden).toMatchObject({ canReport: false, canExport: false, reportEmployees: [], reportDepartments: [] });
    expect(hidden.entries.map(entry => entry.id)).toEqual(['mine']);
    await f.supervisor.get(api + '/rows?view=reports').expect(403);
    await f.supervisor.get(api + '/assignments?view=team').expect(403);
    await f.supervisor.get(api + '/rows?view=personal&employeeId=' + f.employee.id).expect(404);
    expect((await f.supervisor.get(api + '/rows?view=personal').expect(200)).body.items[0].entry.id).toBe('mine');
    await f.review('approved').expect(404);
    await f.excel().expect(403);
    await f.policy(actions);
    for (const id of ['mine', 'other-department', 'other-station']) await f.review('approved', id).expect(404);
    await f.policy(actions, f.employee.id);
    expect((await f.staff.get(api).expect(200)).body.canReport).toBe(false);
    await f.staff.post(api + '/entries/mine/review').set(headers).send({ status: 'approved' }).expect(404);
    await f.excel(f.staff).expect(403);
  } finally { f.close(); }
});
