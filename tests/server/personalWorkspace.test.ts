import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

type Agent = Awaited<ReturnType<typeof loginAgent>>;
const change = async (agent: Agent, op: object) => (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [op] })).body.results[0];
let server: Awaited<ReturnType<typeof createTestServer>>;
beforeEach(async () => { server = await createTestServer(); });
afterEach(() => server.close());

it('syncs preferences and notes across devices of the same account and keeps them private', async () => {
  const owner = await loginAgent(server.app, 'reporter@akhbar.tv');
  const other = await loginAgent(server.app, 'admin@akhbar.tv');
  const user = (await owner.get('/api/v1/auth/me')).body.user;
  const note = { c: 'personalNotes', id: 'note-private', op: 'upsert', d: { ownerId: 'untrusted', title: 'متابعة المناوبة', body: 'مسودة خاصة', pinned: true } };
  const saved = await change(owner, note);
  expect(saved.row.d).toMatchObject({ title: 'متابعة المناوبة', ownerId: user.id, pinned: true });
  const preferences = { c: 'workspacePrefs', id: user.id, op: 'upsert', d: { workSections: { order: ['my-tasks'], hidden: [] } } };
  expect((await change(owner, preferences)).ok).toBe(true);

  const secondDevice = await loginAgent(server.app, 'reporter@akhbar.tv');
  const ownerView = (await secondDevice.get('/api/v1/data')).body;
  expect(ownerView.collections.personalNotes.map(({ id }: { id: string }) => id)).toEqual([note.id]);
  expect(ownerView.collections.workspacePrefs[0].d.workSections.order[0]).toBe('my-tasks');
  const otherView = (await other.get('/api/v1/data')).body;
  expect(otherView.collections.personalNotes).toEqual([]);
  expect(otherView.collections.workspacePrefs).toEqual([]);
  expect(await change(other, { ...note, baseV: saved.row.v })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect(await change(other, preferences)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
  expect((await change(owner, { c: note.c, id: note.id, op: 'delete', baseV: saved.row.v })).ok).toBe(true);
  expect((await secondDevice.get('/api/v1/data/changes').query({ since: ownerView.rev, access: ownerView.access })).body.changes)
    .toEqual([{ c: 'personalNotes', id: note.id, v: saved.row.v + 1, p: saved.row.p, deleted: true }]);
  expect((await other.get('/api/v1/data/changes').query({ since: otherView.rev })).body.changes).toEqual([]);
});

it('keeps inbox organization private and preserves it when an older client saves work sections', async () => {
  const server = await createTestServer();
  try {
    const owner = await loginAgent(server.app, 'editor@akhbar.tv');
    const coworker = await loginAgent(server.app, 'reporter@akhbar.tv');
    const ownerId = 'usr-2';
    const save = (d: object, baseV?: number) => owner.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({
      ops: [{ c: 'workspacePrefs', op: 'upsert', id: ownerId, baseV, d }],
    });
    const workSections = { order: ['my-tasks'], hidden: [] };
    const first = await save({ workSections, chatInbox: { pinned: ['NEWSROOM', 'general', 'general'], archived: ['general'] } });
    expect(first.body.results[0].ok).toBe(true);
    const row = server.db.getRow('workspacePrefs', ownerId)!;
    expect(row.d.chatInbox).toEqual({ pinned: ['newsroom'], archived: ['general'] });
    expect((await save({ workSections }, row.v)).body.results[0].ok).toBe(true);
    expect(server.db.getRow('workspacePrefs', ownerId)?.d.chatInbox).toEqual(row.d.chatInbox);
    expect((await coworker.get('/api/v1/data')).body.collections.workspacePrefs).toEqual([]);
  } finally {
    await server.close();
  }
});

it('preserves typed note organization across old clients and rejects malformed checklist entries', async () => {
  const owner = await loginAgent(server.app, 'reporter@akhbar.tv');
  const id = 'note-organized';
  const content = { title: 'تحضير النشرة', body: 'محتوى', pinned: true };
  const checklist = [{ id: 'item-1', text: 'مراجعة التسجيل', checked: false }];
  const write = (d: object, baseV?: number) => change(owner, { c: 'personalNotes', id, op: 'upsert', d, baseV });
  const saved = await write({ ...content, labels: ['المناوبة', 'المناوبة', 'غزة'], checklist, archived: true });
  expect(saved.row.d).toMatchObject({ labels: ['المناوبة', 'غزة'], checklist, archived: true, pinned: false });
  const olderClient = await write({ ...content, title: 'المناوبة القادمة' }, saved.row.v);
  expect(olderClient.row.d).toMatchObject({ labels: ['المناوبة', 'غزة'], checklist, archived: true, pinned: false });
  const malformed = await write({ ...content, checklist: [...checklist, ...checklist] }, olderClient.row.v);
  expect(malformed).toMatchObject({ ok: false, code: 'INVALID' });
  expect(server.db.getRow('personalNotes', id)?.v).toBe(olderClient.row.v);
});

it('rejects stale deletes and preserves the deletion against a queued note edit', async () => {
  const owner = await loginAgent(server.app, 'reporter@akhbar.tv');
  const id = 'note-conflict';
  const content = { title: 'نسخة قديمة', body: '', pinned: false };
  const write = (d: object, baseV?: number) => change(owner, { c: 'personalNotes', id, op: 'upsert', d, baseV });
  const erase = (baseV: number) => change(owner, { c: 'personalNotes', id, op: 'delete', baseV });
  const first = await write(content);
  const second = await write({ ...content, title: 'نسخة أحدث' }, first.row.v);
  expect(await erase(first.row.v)).toMatchObject({ ok: false, code: 'CONFLICT', current: { v: second.row.v } });
  expect(await erase(second.row.v)).toMatchObject({ ok: true });
  expect(await write(content, second.row.v)).toMatchObject({ ok: false, code: 'NOT_FOUND' });
  expect(await write(content)).toMatchObject({ ok: false, code: 'CONFLICT' });
});

it('binds offline personal operations to the account and database captured at preparation', async () => {
  const employee = await loginAgent(server.app, 'reporter@akhbar.tv');
  const second = await loginAgent(server.app, 'editor@akhbar.tv');
  const initial = await employee.get('/api/v1/data/personal-workspace').expect(200);
  expect(initial.headers['cache-control']).toBe('no-store');
  const { userId, dbId } = initial.body;
  const operation = { c: 'personalNotes', id: 'scoped-offline-note', op: 'upsert', d: { title: 'مسودة محفوظة', body: '', pinned: false } };
  const send = (agent: Agent, scope: object, ops = [operation]) => agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
    .send({ offlineWorkspace: scope, ops });
  await send(second, { userId, dbId }).expect(409);
  await send(employee, { userId, dbId: 'other-database' }).expect(409);
  await send(employee, { userId, dbId }, [{ ...operation, c: 'news' }]).expect(400);
  expect(server.db.getRow('personalNotes', operation.id)).toBeFalsy();
  expect((await send(employee, { userId, dbId }).expect(200)).body.results[0].ok).toBe(true);
  expect((await employee.get('/api/v1/data/personal-workspace')).body.collections.personalNotes)
    .toMatchObject([{ id: operation.id, d: { ownerId: userId } }]);
  expect((await second.get('/api/v1/data/personal-workspace')).body.collections.personalNotes).toEqual([]);
});

it('scopes offline workspace identity to the session when work log access is disabled', async () => {
  const employee = await loginAgent(server.app, 'reporter@akhbar.tv');
  const profile = (await employee.get('/api/v1/data/personal-workspace').expect(200)).body;
  const settings = server.db.getRow('settings', 'singleton')!;
  server.db.writeRow('settings', settings.id, {
    ...settings.d, moduleAccess: { ...settings.d.moduleAccess, tasks: { mode: 'disabled' } },
  }, settings.p, null);
  const metadata = await employee.get('/api/v1/work-log').query({ metadataOnly: '1', offlineReferences: '1' }).expect(200);
  expect(metadata.body).toEqual({ userId: profile.userId, dbId: profile.dbId, timeZone: expect.any(String), configuration: null });
  expect(metadata.headers['cache-control']).toBe('no-store');
  await employee.get('/api/v1/work-log').expect(403);
  await employee.get('/api/v1/work-log/mine').query({ metadataOnly: '1', offlineReferences: '1' }).expect(403);
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('commits private PostgreSQL writes asynchronously and rejects a competing edit', async () => {
  const fixture = await createTestServer({ DATABASE_ENGINE: 'postgresql' });
  try {
    const firstDevice = await loginAgent(fixture.app, 'reporter@akhbar.tv');
    const secondDevice = await loginAgent(fixture.app, 'reporter@akhbar.tv');
    const writeRow = fixture.db.writeRow.bind(fixture.db);
    vi.spyOn(fixture.db, 'writeRow').mockImplementation((...args) => {
      if (args[0] === 'personalNotes' || args[0] === 'personalTasks') throw new Error('Private sync used the blocking writer');
      return writeRow(...args);
    });
    const note = { c: 'personalNotes', id: 'concurrent-note', op: 'upsert', d: { title: 'نص أولي', body: '' } };
    const original = await change(firstDevice, note);
    expect(original.ok).toBe(true);
    const results = await Promise.all([firstDevice, secondDevice].map((device, index) => change(device, {
      ...note, baseV: original.row.v, d: { ...note.d, title: 'تعديل ' + index },
    })));
    expect(results.filter(result => result.ok)).toHaveLength(1);
    expect(results.find(result => !result.ok)).toMatchObject({ code: 'CONFLICT', current: { v: original.row.v + 1 } });
    expect(fixture.db.getRow('personalNotes', note.id)?.v).toBe(original.row.v + 1);

    const commit = fixture.db.commitPersonalMutation.bind(fixture.db);
    const revoke = vi.spyOn(fixture.db, 'commitPersonalMutation').mockImplementationOnce((...args) => {
      fixture.db.deleteUserSessions(args[2]);
      return commit(...args);
    });
    const refused = await change(firstDevice, { ...note, id: 'note-revoked-session' });
    expect(revoke).toHaveBeenCalledOnce();
    expect(refused).toMatchObject({ ok: false, code: 'SYNC_SESSION_CHANGED' });
    expect(fixture.db.getRow('personalNotes', 'note-revoked-session')).toBeNull();

  } finally {
    fixture.close();
  }
});

it('keeps dashboard, work and chat preferences private and preserves optional fields on older-client and stale writes', async () => {
  const owner = await loginAgent(server.app, 'editor@akhbar.tv');
  const other = await loginAgent(server.app, 'reporter@akhbar.tv');
  const id = (await owner.get('/api/v1/auth/me')).body.user.id;
  const workSections = { order: ['my-tasks'], hidden: ['my-news'] };
  const first = await change(owner, { c: 'workspacePrefs', id, op: 'upsert',
    d: { workSections, chatInbox: { pinned: ['NEWSROOM'], archived: [] },
      dashboardSections: { order: ['air', 'air', 'unknown'], hidden: ['work'], hiddenPanels: ['work-trend', 'unknown'] } } });
  expect(first.ok).toBe(true);
  const original = first.row;
  expect(original.d.dashboardSections).toMatchObject({ order: ['air','work','management'], hidden: ['work'], hiddenPanels: ['work-trend'] });
  expect(original.d.workSections.hidden).toEqual(['my-news']);
  const updated = await change(owner, { c: 'workspacePrefs', id, op: 'upsert', baseV: original.v,
    d: { workSections: { order: ['my-personal-tasks'], hidden: [] } } });
  expect(updated.ok).toBe(true);
  expect(updated.row.d.dashboardSections).toEqual(original.d.dashboardSections);
  expect(updated.row.d.chatInbox).toEqual(original.d.chatInbox);
  const stale = await change(owner, { c: 'workspacePrefs', id, op: 'upsert', baseV: original.v,
    d: { workSections, dashboardSections: { order: ['management'] } } });
  expect(stale).toMatchObject({ ok: false, code: 'CONFLICT' });
  const dashboardOnly = await change(owner, { c:'workspacePrefs', id, op:'upsert', baseV: updated.row.v,
    d: { dashboardSections: { order: ['management'], hidden: [] } } });
  expect(dashboardOnly.ok).toBe(true);
  expect(dashboardOnly.row.d.workSections).toEqual(updated.row.d.workSections);
  expect(dashboardOnly.row.d.chatInbox).toEqual(original.d.chatInbox);
  const secondDevice = await loginAgent(server.app, 'editor@akhbar.tv');
  expect((await secondDevice.get('/api/v1/data')).body.collections.workspacePrefs[0].d.dashboardSections).toEqual(dashboardOnly.row.d.dashboardSections);
  expect((await other.get('/api/v1/data')).body.collections.workspacePrefs).toEqual([]);
  expect((await change(other,{ c:'workspacePrefs', id, op:'upsert', d: { dashboardSections: { hidden: ['work'] } } })).ok).toBe(false);
});
