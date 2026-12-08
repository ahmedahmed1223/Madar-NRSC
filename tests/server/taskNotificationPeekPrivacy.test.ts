import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { writeNotification } from '../../src/server/notifications';

it('omits stored task notice snapshots from bootstrap and changes while exact task references obey current assignment', async () => {
  const { app, db, close } = await createTestServer();
  try {
    const user = db.getRow('users', 'usr-6')!;
    db.writeRow('users', user.id, { ...user.d, role: 'SUPPORT_SERVICES' }, user.p, null);
    const title = 'عنوان المهمة المصرّح باطلاعه عند الإسناد';
    const storedTitle = 'عنوان التنبيه الخاص من التخزين';
    const storedText = 'لقطة نص قديمة خاصة بالتكليف';
    const id = 'scoped-quick-peek';
    const task = { id, title, assigneeId: user.id, creatorId: 'usr-1', status: 'TODO' };
    db.writeRow('tasks', id, task, 0, null);
    const notice = writeNotification(db, { userId: user.id, title: storedTitle, message: storedText,
      linkUrl: '/tasks/' + id, category: 'assignment', urgent: true });

    const worker = await loginAgent(app, 'reporter@akhbar.tv');
    const exact = () => worker.post('/api/v1/data/references').set('X-NRCS-Client', 'web').send({ collection: 'tasks', ids: [id] });
    expect((await exact()).body.rows).toMatchObject([{ id, d: { title } }]);

    const firstFeed = await worker.get('/api/v1/data');
    expect(firstFeed.body.collections.notifications.find((row: { id: string }) => row.id === notice)).toMatchObject({
      d: { title: 'إشعار مهمة عاجل', isRead: false, urgent: true },
    });
    expect(firstFeed.text).not.toContain(storedTitle);
    expect(firstFeed.text).not.toContain(storedText);

    db.writeRow('tasks', id, { ...task, assigneeId: 'usr-2' }, 0, null);
    const since = db.currentRev();
    const later = writeNotification(db, { userId: user.id, title: storedTitle, message: storedText,
      linkUrl: '/tasks/' + id, category: 'assignment' });
    expect((await exact()).body.rows).toEqual([]);
    const reloaded = await worker.get('/api/v1/data');
    expect(reloaded.body.collections.notifications.find((row: { id: string }) => row.id === notice)?.d.title).toBe('إشعار مهمة عاجل');
    expect(reloaded.text).not.toContain(title);
    expect(reloaded.text).not.toContain(storedText);
    const updates = await worker.get('/api/v1/data/changes?since=' + since);
    expect(updates.body.changes).toEqual(expect.arrayContaining([expect.objectContaining({ id: later, d: expect.objectContaining({ title: 'إشعار مهمة' }) })]));
    const projected = updates.body.changes.find((row: { id: string }) => row.id === later);
    const mark = (d: Record<string, unknown>) => worker.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [{ c: 'notifications', id: later, op: 'upsert', baseV: projected.v, d }] });
    expect((await mark({ ...projected.d, isRead: true, title: 'لا يحق للمستلم تعديل العنوان' })).body.results[0]).toMatchObject({ ok: false });
    const confirmed = (await mark({ ...projected.d, isRead: true })).body.results[0];
    expect(confirmed).toMatchObject({ ok: true, row: { d: { title: 'إشعار مهمة', isRead: true } } });
    expect(JSON.stringify(confirmed)).not.toContain(storedText);
    expect(db.getRow('notifications', later)?.d).toMatchObject({ title: storedTitle, message: storedText, isRead: true });
    const expiredReceipt = await worker.post('/api/v1/notifications/' + notice + '/acknowledge').set('X-NRCS-Client', 'web').send({});
    expect(expiredReceipt.status).toBe(404);
    expect(updates.text).not.toContain(storedTitle);
    expect(updates.text).not.toContain(storedText);
    expect(db.getRow('notifications', notice)?.d).toMatchObject({ title: storedTitle, message: storedText, isRead: false });
  } finally { close(); }
});

it('binds scoped exact references to the current server database and authenticated actor even for the same task id', async () => {
  const first = await createTestServer();
  const second = await createTestServer();
  const id = 'same-id-across-workspaces';
  const scope = { userId: 'usr-6', dbId: first.db.dbId };
  try {
    const title = 'Different workspace confidential task';
    second.db.writeRow('tasks', id, { id, title, status: 'TODO', assigneeId: 'usr-6' }, 0, null);
    const reporter = await loginAgent(second.app, 'reporter@akhbar.tv');
    const request = (value?: { dbId: string; userId: string }) => reporter.post('/api/v1/data/references').set('X-NRCS-Client', 'web')
      .send({ collection: 'tasks', ids: [id], ...(value ? { scope: value } : {}) });
    const wrongDatabase = await request(scope);
    expect(wrongDatabase.status).toBe(409);
    expect(wrongDatabase.text).not.toContain(title);
    const wrongActor = await request({ userId: 'usr-1', dbId: second.db.dbId });
    expect(wrongActor.status).toBe(409);
    expect(wrongActor.body).toEqual(wrongDatabase.body);
    const correct = await request({ userId: 'usr-6', dbId: second.db.dbId });
    expect(correct.body).toMatchObject({
      scope: { userId: 'usr-6', dbId: second.db.dbId }, rows: [{ id, d: { title } }],
    });
    expect((await request()).body).not.toHaveProperty('scope');
  } finally {
    first.close();
    second.close();
  }
});
