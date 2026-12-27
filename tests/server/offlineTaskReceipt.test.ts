import { randomBytes } from 'node:crypto';
import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

it('reads both response markers after writes and never reuses a former database identity', async () => {
  const { db, close } = await createTestServer();
  try {
    expect(db.syncResponseMetadata()).toEqual({ rev: db.currentRev(), dbId: db.dbId });
    db.writeRow('tasks', 'receipt-marker', { id: 'receipt-marker', title: 'التحقق من النسخة', status: 'TODO' }, 0, null);
    expect(db.syncResponseMetadata()).toEqual({ rev: db.currentRev(), dbId: db.dbId });
    db.setMeta('db_id', 'replacement-for-receipt');
    expect(db.syncResponseMetadata()).toEqual({ rev: db.currentRev(), dbId: 'replacement-for-receipt' });
    db.deleteMeta('db_id');
    const created = db.syncResponseMetadata();
    expect(created.dbId).toBeTruthy();
    expect(created).toEqual({ rev: db.currentRev(), dbId: db.dbId });
  } finally { close(); }
});

it.each(['0', '100'])('confirms the same committed task after a lost reply with no extra row revision at %s percent', async percent => {
  const server = await createTestServer({ MADAR_TASK_SEARCH_PERCENT: percent });
  try {
    const agent = await loginAgent(server.app, 'admin@akhbar.tv');
    const id = 'offline-task-replay-proof';
    const body = { syncScope: { userId: 'usr-1', dbId: server.db.dbId }, ops: [{
      c: 'tasks', op: 'upsert', id, requestId: randomBytes(16).toString('hex'),
      d: { id, title: 'مهمة تجريبية دون اتصال', status: 'TODO', priority: 'NORMAL' },
    }] };
    const submit = () => agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send(body);
    const first = await submit().expect(200);
    expect(first.body).toMatchObject({ dbId: server.db.dbId, rev: server.db.currentRev() });
    expect(first.body.results[0]).toMatchObject({ ok: true, row: { id, v: 1 } });
    const notifications = server.db.listCollection('notifications');
    const audits = server.db.listCollection('auditLogs');
    const replay = await submit().expect(200);
    expect(server.db.getRow('tasks', id)?.v).toBe(1);
    expect(replay.body.results[0]).toMatchObject({ ok: true, row: { id, v: 1 } });
    expect(replay.body.results[0]).toEqual(first.body.results[0]);
    expect(server.db.listCollection('notifications')).toEqual(notifications);
    expect(server.db.listCollection('auditLogs')).toEqual(audits);
    const request = (payload: object, as = agent) => as.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send(payload);
    const different = { ...body, ops: [{ ...body.ops[0], d: { ...body.ops[0].d, title: 'عنوان مختلف' } }] };
    expect((await request(different).expect(200)).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    const foreign = await loginAgent(server.app, 'reporter@akhbar.tv');
    expect((await request(body, foreign).expect(409)).body.code).toBe('SYNC_SCOPE_MISMATCH');
    expect((await request({ ...body, syncScope: { ...body.syncScope, dbId: 'different-database' } }).expect(409)).body.code).toBe('SYNC_SCOPE_MISMATCH');
    const { user: foreignUser } = (await foreign.get('/api/v1/auth/me').expect(200)).body;
    expect((await request({ ...body, syncScope: { ...body.syncScope, userId: foreignUser.id } }, foreign).expect(200)).body.results[0].ok).toBe(false);

    const update = await request({ ...body, ops: [{ ...body.ops[0], baseV: 1, requestId: randomBytes(16).toString('hex'),
      d: { ...first.body.results[0].row.d, description: 'تعديل شرعي من نسخة أحدث' } }] }).expect(200);
    expect(update.body.results[0]).toMatchObject({ ok: true, row: { v: 2 } });
    expect((await submit().expect(200)).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(server.db.getRow('tasks', id)?.v).toBe(2);

    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { tasks: { mode: 'disabled' } } }, settings.p, null);
    const denied = (await submit().expect(200)).body.results[0];
    expect(denied).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(denied).not.toHaveProperty('current');
  } finally { server.close(); }
});

// Run this exact fixture under TEST_DATABASE_ENGINE=postgresql in the native PostgreSQL lane.
it('confirms an existing task edit once after a lost reply and protects newer revisions and its workspace', async () => {
  const server = await createTestServer();
  try {
    const writer = await loginAgent(server.app, 'admin@akhbar.tv');
    const concurrent = await loginAgent(server.app, 'admin@akhbar.tv');
    const foreign = await loginAgent(server.app, 'reporter@akhbar.tv');
    const { user } = (await writer.get('/api/v1/auth/me').expect(200)).body;
    const taskId = 'offline-existing-task-replay-proof';
    const scope = { userId: user.id, dbId: server.db.dbId };
    const compose = (d: object, baseV?: number) => ({ c: 'tasks', id: taskId, op: 'upsert',
      requestId: randomBytes(16).toString('hex'), d, baseV });
    const submit = (agent: typeof writer, op: ReturnType<typeof compose>, syncScope = scope) =>
      agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ syncScope, ops: [op] });
    const first = (await submit(writer, compose({ id: taskId, title: 'مهمة قائمة', description: 'الوصف الأصلي',
      priority: 'NORMAL', status: 'TODO' })).expect(200)).body.results[0];
    expect(first).toMatchObject({ ok: true, row: { id: taskId, v: 1 } });
    const offlineEdit = compose({ ...first.row.d, description: 'تعديل دون اتصال' }, 1);
    const competing = compose({ ...first.row.d, description: 'تعديل الجهاز الآخر من النسخة القديمة' }, 1);

    // Simulate that the caller receives none of this acknowledgment after the server commit.
    const dropped = (await submit(writer, offlineEdit).expect(200)).body.results[0];
    expect(dropped).toMatchObject({ ok: true, row: { id: taskId, v: 2, d: { description: 'تعديل دون اتصال' } } });
    const notifications = server.db.listCollection('notifications');
    const audits = server.db.listCollection('auditLogs');
    const replay = (await submit(writer, offlineEdit).expect(200)).body.results[0];
    expect(replay).toEqual(dropped);
    expect(server.db.listCollection('tasks').filter(row => row.id === taskId)).toHaveLength(1);
    expect(server.db.getRow('tasks', taskId)?.v).toBe(2);
    expect(server.db.listCollection('notifications')).toEqual(notifications);
    expect(server.db.listCollection('auditLogs')).toEqual(audits);
    expect((await submit(foreign, offlineEdit).expect(409)).body.code).toBe('SYNC_SCOPE_MISMATCH');
    expect((await submit(writer, offlineEdit, { ...scope, dbId: 'other-db' }).expect(409)).body.code).toBe('SYNC_SCOPE_MISMATCH');
    expect((await submit(concurrent, competing).expect(200)).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(server.db.getRow('tasks', taskId)?.d.description).toBe('تعديل دون اتصال');

    const latest = compose({ ...dropped.row.d, description: 'التعديل الصحيح من النسخة الثانية' }, 2);
    expect((await submit(concurrent, latest).expect(200)).body.results[0]).toMatchObject({ ok: true, row: { v: 3 } });
    expect((await submit(writer, offlineEdit).expect(200)).body.results[0]).toMatchObject({ ok: false, code: 'CONFLICT' });
    expect(server.db.getRow('tasks', taskId)).toMatchObject({ v: 3, d: { description: 'التعديل الصحيح من النسخة الثانية' } });
  } finally { server.close(); }
});
