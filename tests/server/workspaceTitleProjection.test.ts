import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const endpoint = '/api/v1/data/references';
const headers = { 'X-NRCS-Client': 'web' };
const projection = 'workspace-titles';

it('projects only authorized tab labels, rechecks assignments and keeps full scoped reads single-record', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const reporter = db.getRow('users', db.findUserIdByEmail('reporter@akhbar.tv')!)!;
    db.writeRow('users', reporter.id, { ...reporter.d, role: 'SUPPORT_SERVICES' }, reporter.p, null);
    const actor = await loginAgent(app, 'reporter@akhbar.tv');
    const scope = { userId: reporter.id, dbId: db.dbId };
    const read = (ids: string[]) => actor.post(endpoint).set(headers).send({ collection: 'tasks', projection, scope, ids });
    const task = { title: 'عنوان خاص', assigneeId: reporter.id, status: 'TODO', description: 'private note' };
    const ids = ['tab-z', 'tab-other', 'tab-missing', 'tab-deleted', 'tab-invalid', 'tab-empty', 'tab-a'];
    db.writeRow('tasks', 'tab-a', { ...task, id: 'tab-a', title: 'مقدمة' }, 1, null);
    db.writeRow('tasks', 'tab-z', { ...task, id: 'tab-z', title: 'نشرة' }, 2, null);
    db.writeRow('tasks', 'tab-other', { ...task, id: 'tab-other', assigneeId: 'usr-2' }, 3, null);
    db.writeRow('tasks', 'tab-deleted', { ...task, id: 'tab-deleted', deletedAt: new Date().toISOString() }, 4, null);
    db.writeRow('tasks', 'tab-invalid', { ...task, id: 'tab-other' }, 5, null);
    db.writeRow('tasks', 'tab-empty', { ...task, id: 'tab-empty', title: '   ' }, 6, null);
    const result = await read(ids).expect(200);
    expect(result.headers['cache-control']).toBe('no-store');
    expect(result.body).toEqual({ success: true, scope, titles: [{ id: 'tab-z', title: 'نشرة' }, { id: 'tab-a', title: 'مقدمة' }] });
    db.writeRow('tasks', 'tab-z', { ...task, id: 'tab-z', assigneeId: 'usr-2' }, 2, null);
    expect((await read(ids).expect(200)).body.titles).toEqual([{ id: 'tab-a', title: 'مقدمة' }]);
    await actor.post(endpoint).set(headers).send({ scope, collection: 'tasks', ids }).expect(409);
    const full = await actor.post(endpoint).set(headers).send({ scope, collection: 'tasks', ids: ['tab-a'] }).expect(200);
    expect(full.body.rows[0].d.description).toBe('private note');
  } finally { close(); }
});

it('uses programme names for all twelve slots and rejects malformed or stale batches before lookup', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const actor = await loginAgent(app, 'admin@akhbar.tv');
    const scope = { userId: db.findUserIdByEmail('admin@akhbar.tv')!, dbId: db.dbId };
    const ids = Array.from({ length: 12 }, (_, i) => 'programme-' + i);
    ids.forEach((id, i) => db.writeRow('programs', id, { id, name: id, title: 'not a label', notes: 'private' }, i, null));
    const read = (override: Record<string, unknown>) => actor.post(endpoint).set(headers)
      .send({ collection: 'programs', projection, ids, scope, ...override });
    expect((await read({}).expect(200)).body).toEqual({ success: true, scope, titles: ids.map(id => ({ id, title: id })) });
    const calls = vi.spyOn(db, 'entityRowsFor');
    for (const invalid of [[], [...ids, 'extra'], [ids[0], ids[0]], ['x y'], ['.'], ['..'], ['draft-test'], ['new']]) {
      await read({ ids: invalid }).expect(400);
    }
    await read({ collection: 'tasks', scope: undefined }).expect(409);
    await read({ collection: 'media' }).expect(409);
    await read({ scope: { ...scope, dbId: 'old' } }).expect(409);
    await read({ scope: { ...scope, userId: 'other' } }).expect(409);
    await read({ ids: [ids[0]], projection: 'future' }).expect(400);
    expect(calls).not.toHaveBeenCalled();
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { programmes: { mode: 'disabled' } } }, settings.p, null);
    await read({}).expect(403);
  } finally { vi.restoreAllMocks(); close(); }
});
