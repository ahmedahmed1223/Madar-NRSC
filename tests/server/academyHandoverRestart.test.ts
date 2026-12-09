import { expect, it, vi } from 'vitest';
import type request from 'supertest';
import { createApp } from '../../src/server/app';
import { NewsroomDatabase } from '../../src/server/db';
import { createTestServer, loginAgent } from '../helpers';

const day = '2026-01-14';
const at = day + 'T10:00:00.000Z';
const header = { 'X-NRCS-Client': 'web' };
const a = 'academy-east';
const b = 'academy-west';
const handovers = '/api/v1/shift-handovers';
const publication = handovers + '/academy-morning-handover';
const offers = publication + '/transfer-offers';
const task = 'academy-east-field-task';
const otherTask = 'academy-west-field-task';

async function sync(agent: request.Agent, c: string, id: string, d: object, baseV?: number) {
  const response = await agent.post('/api/v1/data/sync').set(header).send({ ops: [{ c, id, d, baseV, op: 'upsert' }] }).expect(200);
  return response.body.results[0];
}

it('persists a least-privilege training handover and exact receipt across real SQLite app restart', async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(at) });
  vi.stubEnv('MADAR_HANDOVER_TASK_TRANSFER', '1');
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', '');
  const unexpectedExternal = vi.fn(() => { throw new Error('No external connection is permitted in the training fixture'); });
  vi.stubGlobal('fetch', unexpectedExternal);
  const start = await createTestServer({
    DATABASE_ENGINE: 'sqlite',
    WIRE_POLL_MINUTES: '0', NOTIFY_DELIVERY_SECONDS: '0', STORAGE_SYNC_SECONDS: '0',
  });
  let reopened: NewsroomDatabase | undefined;
  const actors = async (app: typeof start.app) => {
    const [manager, author, recipient, outsider] = await Promise.all([
      loginAgent(app, 'editor@akhbar.tv'), loginAgent(app, 'journalist@akhbar.tv'),
      loginAgent(app, 'reporter@akhbar.tv'), loginAgent(app, 'producer@akhbar.tv'),
    ]);
    return { manager, author, recipient, outsider };
  };
  const broadcastingState = (db: NewsroomDatabase) => ({
    onAir: db.listCollection('onAir'),
    offlineAir: db.listCollection('offlineAirSessions'),
    broadcastState: db.listCollection('broadcastState'),
  });
  try {
    const db = start.db;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d, organizationName: 'مدار | تدريب', defaultTimezone: 'UTC',
      stations: [{ id: 'gaza', name: 'المركز التدريبي', isMain: true }, { id: a, name: 'موقع التدريب الأول', linkedIds: [] }, { id: b, name: 'موقع التدريب الثاني', linkedIds: [] }],
    }, settings.p, null);
    const template = db.getRow('roles', 'role-editor')!.d;
    const r = (id: string, permissions: string[]) => db.writeRow('roles', id,
      { ...template, id, roleCode: id, nameAr: id, isSystemRole: false, permissions, screens: undefined }, 100, null);
    r('academy-supervisor', ['tasks.view', 'tasks.create_assign', 'handover.view', 'handover.manage']);
    r('academy-author', ['tasks.view', 'handover.view', 'handover.publish']);
    r('academy-recipient', ['tasks.view', 'handover.view']);
    for (const [id, stationId, customRoleId] of [
      ['usr-2', a, 'academy-supervisor'], ['usr-3', a, 'academy-author'], ['usr-6', a, 'academy-recipient'], ['usr-4', b, 'academy-supervisor'],
    ]) {
      const user = db.getRow('users', id)!;
      db.writeRow('users', id, { ...user.d, stationId, customRoleId, customPermissions: [], departmentId: 'newsroom' }, user.p, null);
    }
    db.writeRow('roster', 'academy-roster-incoming', {
      id: 'academy-roster-incoming', departmentId: 'newsroom', userId: 'usr-6', date: day,
      shift: 'EVENING', startTime: '09:45', endTime: '15:00',
    }, 0, null);

    const liveBefore = broadcastingState(db);
    const { manager, author, recipient, outsider } = await actors(start.app);
    const taskData = (id: string, stationId: string, assigneeId: string) => ({
      id, title: 'مهمة تدريبية ' + id, stationId, assigneeId, departmentId: 'newsroom', status: 'TODO', priority: 'MEDIUM',
    });
    expect(await sync(manager, 'tasks', task, taskData(task, a, 'usr-3'))).toMatchObject({ ok: true });
    expect(await sync(outsider, 'tasks', otherTask, taskData(otherTask, b, 'usr-4'))).toMatchObject({ ok: true });
    const otherBefore = db.getRow('tasks', otherTask)!;
    expect(await sync(manager, 'tasks', otherTask, { ...otherBefore.d, title: 'تعديل غير مصرّح' }, otherBefore.v))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await sync(manager, 'tasks', 'academy-cross-station-new', taskData('academy-cross-station-new', b, 'usr-2')))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(await sync(recipient, 'tasks', 'academy-unauthorized-new', taskData('academy-unauthorized-new', a, 'usr-6')))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    // Exercise a real permitted cooperation and retain the explicit assignment after it ends.
    const scoped = db.getRow('settings', 'singleton')!;
    const linkedStations = scoped.d.stations.map((station: { id: string }) =>
      station.id === a ? { ...station, linkedIds: [b] } : station);
    db.writeRow('settings', scoped.id, { ...scoped.d, stations: linkedStations }, scoped.p, null);
    const handoffTask = 'academy-retained-cross-station-assignment';
    expect(await sync(outsider, 'tasks', handoffTask, taskData(handoffTask, b, 'usr-6'))).toMatchObject({ ok: true });
    const handoffBefore = db.getRow('tasks', handoffTask)!;
    expect(await sync(manager, 'tasks', handoffTask, { ...handoffBefore.d, title: 'تنسيق خلال تعاون مصرح' }, handoffBefore.v))
      .toMatchObject({ ok: true });
    const lockId = 'tasks:' + handoffTask;
    const lease = { id: lockId, collection: 'tasks', entityId: handoffTask, explicit: true };
    expect(await sync(manager, 'editLocks', lockId, lease)).toMatchObject({ ok: true });
    db.writeRow('settings', scoped.id, scoped.d, scoped.p, null);
    const heldLease = db.getRow('editLocks', lockId)!;
    expect(await sync(manager, 'editLocks', lockId, { ...lease, heartbeat: 1 }, heldLease.v))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(db.getRow('editLocks', lockId)).toEqual(heldLease);
    expect((await manager.post('/api/v1/data/locks/release').set(header).send({ id: lockId }).expect(200)).body)
      .toMatchObject({ released: true });
    expect(db.getRow('editLocks', lockId)).toBeNull();
    expect(await sync(manager, 'editLocks', lockId, lease)).toMatchObject({ ok: false, code: 'FORBIDDEN' });
    const retained = db.getRow('tasks', handoffTask)!;
    expect(await sync(recipient, 'tasks', handoffTask, { ...retained.d, status: 'IN_PROGRESS' }, retained.v))
      .toMatchObject({ ok: true, row: { d: { stationId: b, assigneeId: 'usr-6', status: 'IN_PROGRESS' } } });
    const progressed = db.getRow('tasks', handoffTask)!;
    expect(await sync(recipient, 'tasks', handoffTask, { ...progressed.d, stationId: a }, progressed.v))
      .toMatchObject({ ok: false, code: 'FORBIDDEN' });
    expect(db.getRow('tasks', handoffTask)).toEqual(progressed);

    const draft = {
      id: 'academy-morning-handover', schemaVersion: 1, departmentId: 'newsroom', sourceDate: day, sourceShift: 'MORNING',
      recipientDate: day, recipientShift: 'EVENING', title: 'تسليم تدريبي داخلي', note: 'مواد مصطنعة فقط',
      references: [{ collection: 'tasks', id: task, note: 'المخرج لم يُنجز بعد' }],
    };
    const saved = (await author.post(handovers).set(header).send(draft).expect(200)).body.row;
    await recipient.get(publication).expect(404);
    await author.post(publication + '/publish').set(header).send({ baseV: saved.v }).expect(200);
    await outsider.post(publication + '/acknowledge').set(header).send({ note: '' }).expect(403);
    const originalTask = db.getRow('tasks', task)!;
    const issue = { taskId: task, expectedTaskVersion: originalTask.v, recipientId: 'usr-6',
      requestId: 'academy-offer-0001', expiresAt: day + 'T10:30:00.000Z',
    };
    await outsider.post(offers).set(header).send(issue).expect(404);
    const offered = (await manager.post(offers).set(header).send(issue).expect(201)).body.data;
    expect(db.getRow('tasks', task)).toEqual(originalTask);

    const installation = db.dbId;
    db.close();
    reopened = new NewsroomDatabase(start.dir, undefined, undefined, undefined, start.config.database.storedSecrets);
    expect(reopened.dbId).toBe(installation);
    const app = createApp(reopened, start.config).app;
    const after = await actors(app);
    const observed = (await after.recipient.get(publication).expect(200)).body.row;
    expect(observed).toMatchObject({ canAcknowledge: true, d: { title: draft.title, state: 'PUBLISHED' }, receipts: [] });
    const first = await after.recipient.post(publication + '/acknowledge').set(header).send({ note: 'استلمت التسليم التدريبي' }).expect(200);
    const retry = await after.recipient.post(publication + '/acknowledge').set(header).send({ note: 'محاولة مكررة' }).expect(200);
    expect(retry.body.receipt).toEqual(first.body.receipt);
    expect(first.body.receipt).toMatchObject({ publicationId: draft.id, userId: 'usr-6' });
    expect(reopened.listCollection('handoverReceipts').filter(row => row.d.publicationId === draft.id)).toHaveLength(1);
    expect(reopened.getRow('tasks', task)).toEqual(originalTask);
    await after.outsider.post(offers + '/' + offered.id + '/accept').set(header).send({}).expect(404);
    const accepted = (await after.recipient.post(offers + '/' + offered.id + '/accept').set(header).send({}).expect(200)).body.data;
    const replay = (await after.recipient.post(offers + '/' + offered.id + '/accept').set(header).send({}).expect(200)).body.data;
    expect(replay).toEqual(accepted);
    expect(reopened.getRow('tasks', task)).toMatchObject({ v: originalTask.v + 1, d: { stationId: a, assigneeId: 'usr-6', status: 'TODO' } });
    expect(reopened.getRow('tasks', otherTask)).toEqual(otherBefore);
    expect(reopened.getRow('tasks', handoffTask)).toEqual(progressed);
    expect(reopened.listCollection('auditLogs').filter(row => row.d.actionType === 'HANDOVER_TASK_TRANSFER_ACCEPTED')).toHaveLength(1);
    for (const agent of [after.manager, after.recipient]) {
      expect(await sync(agent, 'onAir', 'bul-demo-main', { episodeId: 'bul-demo-main', status: 'LIVE' })).toMatchObject({ ok: false, code: 'FORBIDDEN' });
      await agent.put('/api/v1/cg/' + a + '/settings').set(header).send({}).expect(403);
      await agent.post('/api/v1/cg/' + a + '/test').set(header).send({}).expect(403);
    }
    expect(broadcastingState(reopened)).toEqual(liveBefore);
    expect(reopened.listCollection('auditLogs').filter(row => ['CG_TEST', 'CG_SETTINGS'].includes(row.d.actionType))).toEqual([]);
    expect(unexpectedExternal).not.toHaveBeenCalled();
  } finally {
    reopened?.close();
    start.close();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
});
