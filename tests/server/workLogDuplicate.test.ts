import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const api = '/api/v1/work-log';
const headers = { 'X-NRCS-Client': 'web' };
const grant = 'workLog.delete_duplicate';
const reason = 'سُجّل التقرير مرتين في نهاية المناوبة';

async function fixture() {
  const server = await createTestServer();
  const { db, app } = server;
  const settings = db.getRow('settings', 'singleton')!;
  const head = db.getRow('users', 'usr-3')!;
  const employee = db.getRow('users', 'usr-5')!;
  db.writeRow('settings', settings.id, { ...settings.d, departments: [
    { id: 'desk', name: 'التحرير', stationIds: ['gaza', 'beirut'], headUserId: head.id },
    { id: 'other', name: 'البرامج', stationIds: ['gaza'], headUserId: 'usr-4' },
  ] }, settings.p, null);
  for (const row of [head, employee]) {
    db.writeRow('users', row.id, { ...row.d, departmentId: 'desk', stationId: 'gaza',
      stationScopeIds: ['gaza'], customPermissions: ['tasks.view'] }, row.p, null);
  }
  const entry = (id: string, overrides = {}) => db.writeRow('workLogEntries', id, {
    id, departmentId: 'desk', stationId: 'gaza', employeeId: employee.id, employeeName: employee.d.fullName,
    status: 'pending', workDate: '2026-12-08', createdAt: '2026-12-08T10:00:00Z', templateId: 'article',
    templateSnapshot: { id: 'article', title: 'تحرير', reviewRequired: true, titleFieldId: 'subject',
      fields: [{ id: 'subject', kind: 'text', label: 'العنوان', required: true }] },
    values: { subject: 'تقرير ' + id }, ...overrides,
  }, 0, employee.id);
  const original = entry('original', { status: 'approved', workDate: '2026-12-07' });
  const target = entry('duplicate');
  const admin = await loginAgent(app, 'admin@akhbar.tv');
  const supervisor = await loginAgent(app, head.d.email);
  const staff = await loginAgent(app, employee.d.email);
  const permissions = async (...rules: string[]) => {
    const path = '/api/v1/admin/permissions';
    const { body } = await admin.get(path).expect(200);
    await admin.put(path).set(headers).send({ version: body.data.version, kind: 'user', id: head.id,
      permissions: ['tasks.view', ...rules] }).expect(200);
  };
  const stored = (id: string) => db.getRow('workLogEntries', id);
  const body = { version: target.v, originalId: original.id, originalVersion: original.v, reason };
  const candidates = (id = target.id) => supervisor.get(api + '/entries/' + id + '/duplicate-candidates');
  const remove = (id = target.id, changes = {}, user = supervisor) => user
    .post(api + '/entries/' + id + '/delete-duplicate').set(headers).send({ ...body, ...changes });
  const audit = () => db.listCollection('auditLogs').map(row => row.d)
    .filter(event => event.actionType === 'WORK_LOG_DUPLICATE_DELETED');
  return { ...server, supervisor, admin, head, staff, entry, target, original, permissions, candidates, remove, stored, audit };
}

it('limits candidate summaries and every delete check to the same employee, department, station and current permission', async () => {
  const f = await fixture();
  try {
    f.entry('other-employee', { employeeId: 'usr-4' });
    f.entry('other-department', { departmentId: 'other' });
    f.entry('other-station', { stationId: 'beirut' });
    f.entry('own', { employeeId: f.head.id });
    await f.candidates().expect(404);
    await f.remove().expect(404);
    await f.permissions(grant);
    const rows = () => f.supervisor.get(api + '/rows?view=reports&entryId=' + f.target.id).expect(200);
    expect((await rows()).body.items[0].entry.canDeleteDuplicate).toBe(true);
    const { body } = await f.candidates().expect(200);
    expect(body.items).toEqual([{ id: f.original.id, version: f.original.v, status: 'approved',
      title: 'تقرير original', workDate: '2026-12-07', createdAt: f.original.d.createdAt }]);
    for (const id of ['other-department', 'other-station', 'own', 'missing']) {
      await f.candidates(id).expect(404);
      await f.remove(id).expect(404);
    }
    for (const originalId of ['other-department', 'other-station', 'other-employee', 'missing']) {
      await f.remove(f.target.id, { originalId }, f.admin).expect(404);
    }
    await f.permissions('!' + grant);
    expect((await rows()).body.items[0].entry.canDeleteDuplicate).toBe(false);
    await f.remove().expect(404);
    await f.permissions(grant, '!workLog.view');
    await f.candidates().expect(404);
    await f.remove().expect(404);
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.audit()).toEqual([]);
  } finally { f.close(); }
});

it('requires two distinct current versions and a reason, keeps the approved original and audits exactly once', async () => {
  const f = await fixture();
  try {
    await f.permissions(grant, '!workLog.correct', '!workLog.approve', '!workLog.return');
    await f.supervisor.delete(api + '/entries/' + f.target.id).set(headers).send({ version: f.target.v }).expect(404);
    for (const invalid of [{ reason: undefined }, { reason: '   ' }, { reason: 'اب' }, { reason: 'أ'.repeat(501) },
      { version: undefined }, { originalVersion: undefined }, { originalId: undefined }]) {
      await f.remove(f.target.id, invalid).expect(400);
    }
    await f.remove(f.target.id, { originalId: f.target.id }).expect(404);
    await f.remove(f.target.id, { version: f.target.v + 1 }).expect(409);
    await f.remove(f.target.id, { originalVersion: f.original.v + 1 }).expect(409);
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.audit()).toEqual([]);
    await f.remove().expect(200);
    await f.remove().expect(404);
    expect(f.stored(f.target.id)).toBeNull();
    expect(f.stored(f.original.id)).toEqual(f.original);
    const events = f.audit();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ targetEntity: 'WORK_LOG', targetId: f.target.id, userId: f.head.id });
    for (const value of [reason, f.target.id, f.original.id]) expect(events[0].details).toContain(value);
    const recorded = f.entry('recorded', { status: 'recorded', templateSnapshot: { ...f.target.d.templateSnapshot, reviewRequired: false } });
    await f.remove(recorded.id, { version: recorded.v }).expect(200);
    const personal = f.entry('personal');
    await f.staff.delete(api + '/entries/' + personal.id).set(headers).send({ version: personal.v }).expect(200);
    expect(f.stored(personal.id)).toBeNull();
    expect(f.audit()).toHaveLength(2);
  } finally { f.close(); }
});

it('rechecks the retained entry after the system administrator opens the list and before deleting anything', async () => {
  const f = await fixture();
  try {
    const account = f.db.getRow('users', 'usr-2')!;
    f.db.writeRow('users', account.id, { ...account.d, role: 'ADMIN', customPermissions: [] }, account.p, null);
    const manager = await loginAgent(f.app, account.d.email);
    const path = api + '/entries/' + f.target.id + '/duplicate-candidates';
    const { body } = await manager.get(path).expect(200);
    expect(body.items[0]).toMatchObject({ id: f.original.id, version: f.original.v });
    const revised = f.entry(f.original.id, { values: { subject: 'تصحيح عنوان المحرر' } });
    await f.remove(f.target.id, {}, manager).expect(409);
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.stored(revised.id)).toEqual(revised);
    expect(f.audit()).toEqual([]);
    await f.remove(f.target.id, { originalVersion: revised.v }, manager).expect(200);
    expect(f.audit()).toMatchObject([{ userId: account.id, targetId: f.target.id }]);
    expect(f.stored(revised.id)).toEqual(revised);
  } finally { f.close(); }
});

it('requires a separate authorized return before removing an approved duplicate', async () => {
  const f = await fixture();
  try {
    const approved = f.entry('published', { status: 'approved' });
    const review = (overrides = {}) => f.supervisor.post(api + '/entries/' + approved.id + '/review').set(headers)
      .send({ version: approved.v, status: 'returned', reopenDuplicate: true, note: reason, ...overrides });
    const away = f.entry('away', { status: 'approved', stationId: 'beirut' });
    await f.permissions(grant, 'workLog.return');
    await f.supervisor.post(api + '/entries/' + away.id + '/review').set(headers)
      .send({ version: away.v, status: 'returned', reopenDuplicate: true, note: reason }).expect(404);
    expect(f.stored(away.id)).toEqual(away);
    await f.permissions(grant, 'workLog.return', '!workLog.view');
    await review().expect(404);
    await f.permissions(grant, '!workLog.return');
    await f.remove(approved.id, { version: approved.v }).expect(409);
    await review().expect(403);
    await f.permissions('!' + grant, 'workLog.return');
    await review().expect(403);
    await f.permissions(grant, 'workLog.return');
    await review({ reopenDuplicate: undefined }).expect(409);
    await review({ note: '  ' }).expect(400);
    await review({ values: { subject: 'تغيير غير مسموح' } }).expect(400);
    await review({ version: approved.v + 1 }).expect(409);
    expect(f.stored(approved.id)).toEqual(approved);
    await review().expect(200);
    const returned = f.stored(approved.id)!;
    expect(returned.d.status).toBe('returned');
    expect(f.audit()).toEqual([]);
    await f.remove(approved.id, { version: approved.v }).expect(409);
    await f.remove(approved.id, { version: returned.v }).expect(200);
    expect(f.stored(approved.id)).toBeNull();
    expect(f.stored(f.original.id)).toEqual(f.original);
    expect(f.audit()).toHaveLength(1);
    // Only the original and an out-of-scope record remain after both duplicates are deleted.
    await f.remove().expect(200);
    await f.supervisor.post(api + '/entries/' + f.original.id + '/review').set(headers)
      .send({ version: f.original.v, status: 'returned', reopenDuplicate: true, note: reason }).expect(409);
    expect(f.stored(f.original.id)).toEqual(f.original);
  } finally { f.close(); }
});

it('rolls back both deletion and audit on a failed audit write', async () => {
  const f = await fixture();
  try {
    await f.permissions(grant);
    const write = f.db.writeRow.bind(f.db);
    const failed = vi.spyOn(f.db, 'writeRow').mockImplementation((...args) => {
      const row = write(...args);
      if (args[0] === 'auditLogs' && row.d.actionType === 'WORK_LOG_DUPLICATE_DELETED') throw new Error('test audit interruption');
      return row;
    });
    try { await f.remove().expect(500); } finally { failed.mockRestore(); }
    expect(f.stored(f.target.id)).toEqual(f.target);
    expect(f.stored(f.original.id)).toEqual(f.original);
    expect(f.audit()).toEqual([]);
    await f.remove().expect(200);
    expect(f.audit()).toHaveLength(1);
  } finally { f.close(); }
});
