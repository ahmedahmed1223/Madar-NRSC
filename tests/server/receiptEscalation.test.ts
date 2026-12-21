import { expect, it, vi } from 'vitest';
import { NewsroomDatabase } from '../../src/server/db';
import * as notifications from '../../src/server/notifications';
import { sendDueReceiptEscalations } from '../../src/server/receiptEscalation';
import { executeScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { createTestServer, loginAgent } from '../helpers';

// The same scheduler also checks guests in the next 30 minutes. Keep these
// fixtures independent of the runner clock, including after reopening the DB.
function clearSeedGuestBookings(db: NewsroomDatabase) {
  for (const row of db.listCollection('episodes')) {
    if (row.d.guests?.length) db.writeRow('episodes', row.id, { ...row.d, guests: [] }, row.p, null);
  }
}

it('keeps an actual urgent assignment unqueued when escalation is not configured', async () => {
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', '');
  const server = await createTestServer();
  try {
    clearSeedGuestBookings(server.db);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const assignee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', assignee.id, { ...assignee.d, stationId: 'gaza', departmentId: 'newsroom' }, assignee.p, null);
    const result = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
      c: 'tasks', op: 'upsert', id: 'default-off-task', d: { id: 'default-off-task', title: 'default-off-task',
        status: 'TODO', assigneeId: 'usr-3', priority: 'CRITICAL', departmentId: 'newsroom', stationId: 'gaza' },
    }] }).expect(200);
    expect(result.body.results[0].ok, result.body.results[0].message).toBe(true);
    expect(server.db.listCollection('notifications').some(row => row.d.linkUrl === '/tasks/default-off-task')).toBe(true);
    expect(server.db.getMeta('receipt-escalation-queue.v1')).toBeFalsy();
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 6 * 60_000 });
    executeScheduledWrites(server.db, { job: 'workReminders' });
    expect(server.db.listCollection('notifications').filter(row => row.d.inAppOnly)).toEqual([]);
  } finally { vi.useRealTimers(); server.close(); vi.unstubAllEnvs(); }
});

it('escalates only opted-in unacknowledged urgent assignments once to the current scoped lead', async () => {
  const station = 'gaza';
  const departmentId = 'newsroom';
  // PostgreSQL dispatch authenticates inside a native worker with a real wall clock
  // and the startup environment, not this Vitest worker's later timer/env state.
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', JSON.stringify([{ kind: 'assignment', stationId: station, departmentId, graceMinutes: 5 }]));
  const server = await createTestServer();
  const postgres = server.db.engine === 'postgresql';
  const clock = postgres ? Date.now() : Date.parse('2026-10-11T20:58:00.000Z'); // Gaza: 23:58 and crosses midnight.
  if (!postgres) vi.useFakeTimers({ toFake: ['Date'], now: clock });
  try {
    clearSeedGuestBookings(server.db);
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const worker = await loginAgent(server.app, 'journalist@akhbar.tv');
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: postgres ? 'UTC' : 'Asia/Gaza' }, settings.p, null);
    for (const [id, stationId] of [['usr-1', 'beirut'], ['usr-2', station], ['usr-3', station]]) {
      const user = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...user.d, stationId, departmentId }, user.p, null);
    }
    const task = async (id: string) => {
      const result = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
        c: 'tasks', op: 'upsert', id, d: { id, title: id, status: 'TODO', assigneeId: 'usr-3', priority: 'CRITICAL', departmentId, stationId: station },
      }] }).expect(200);
      expect(result.body.results[0].ok, result.body.results[0].message).toBe(true);
      const notice = server.db.listCollection('notifications').find(row => row.d.linkUrl === `/tasks/${id}` && row.d.userId === 'usr-3');
      expect(notice).toBeDefined();
      return notice!.id;
    };
    const acknowledged = await task('new-urgent-acknowledged');
    await worker.post(`/api/v1/notifications/${acknowledged}/acknowledge`).set('X-NRCS-Client', 'web').send({}).expect(200);
    await task('new-urgent-reassigned');
    const moved = server.db.getRow('tasks', 'new-urgent-reassigned')!;
    server.db.writeRow('tasks', moved.id, { ...moved.d, assigneeId: 'usr-2' }, moved.p, null);
    await task('new-urgent-awaiting-receipt');
    const evaluation = postgres ? Date.now() + 6 * 60_000 : clock + 5 * 60_000;
    const from = new Date(evaluation - 30 * 60_000).toISOString();
    const until = new Date(evaluation + 30 * 60_000).toISOString();
    const roster = (id: string, userId: string) => server.db.writeRow('roster', id, {
      id, departmentId, userId, date: postgres ? from.slice(0, 10) : '2026-10-11', shift: 'NIGHT', isLead: true,
      startTime: postgres ? from.slice(11, 16) : '22:00', endTime: postgres ? until.slice(11, 16) : '06:00',
    }, 0, null);
    roster('outside-station-lead', 'usr-1');
    const run = () => executeScheduledWrites(server.db, { job: 'workReminders' });
    const notices = () => server.db.listCollection('notifications').filter(row => row.d.inAppOnly);
    run();
    expect(notices()).toEqual([]);
    roster('new-on-duty-lead', 'usr-2');
    vi.useFakeTimers({ toFake: ['Date'], now: evaluation });
    run();
    expect(notices()).toMatchObject([{ d: { userId: 'usr-2', linkUrl: '/tasks/new-urgent-awaiting-receipt', inAppOnly: true } }]);
    run();
    expect(notices()).toHaveLength(1);
    const { postgresSchema, postgresUrl, storedSecrets } = server.config.database;
    server.db.close();
    const reopened = new NewsroomDatabase(server.dir,
      postgres ? { engine: 'postgresql', schema: postgresSchema } : undefined, postgresUrl, undefined, storedSecrets);
    try {
      executeScheduledWrites(reopened, { job: 'workReminders' });
      const saved = reopened.listCollection('notifications').filter(row => row.d.inAppOnly);
      expect(saved).toMatchObject([{ d: { userId: 'usr-2', linkUrl: '/tasks/new-urgent-awaiting-receipt' } }]);
      expect(saved).toHaveLength(1);
    } finally { reopened.close(); }
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); server.close(); }
});

it('consumes a closed assignment once without attempting an escalation, including after SQLite reopen', async () => {
  const id = 'escalation-assignment-closed';
  const stationId = 'gaza';
  const departmentId = 'newsroom';
  const queue = 'receipt-escalation-queue.v1';
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', JSON.stringify([{ kind: 'assignment', stationId, departmentId, graceMinutes: 5 }]));
  const server = await createTestServer({ DATABASE_ENGINE: 'sqlite' });
  const clock = Date.parse('2026-10-11T18:55:00.000Z');
  const dueAt = clock + 5 * 60_000;
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  let notify: ReturnType<typeof vi.spyOn> | undefined;
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const assignee = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', assignee.id, { ...assignee.d, stationId, departmentId }, assignee.p, null);
    const result = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
      c: 'tasks', op: 'upsert', id, d: { id, title: id, status: 'TODO', assigneeId: assignee.id,
        priority: 'CRITICAL', departmentId, stationId },
    }] }).expect(200);
    expect(result.body.results[0].ok, result.body.results[0].message).toBe(true);
    const queued = JSON.parse(server.db.getMeta(queue) || '[]');
    expect(queued).toMatchObject([{ kind: 'assignment', entityId: id, recipientId: assignee.id, dueAt }]);

    const notices = (db: NewsroomDatabase) => db.listCollection('notifications').filter(row => row.d.linkUrl === `/tasks/${id}`);
    const audits = (db: NewsroomDatabase) => db.listCollection('auditLogs').filter(row =>
      row.d.targetId === id && row.d.actionType.startsWith('RECEIPT_ESCALATION_'));
    const before = notices(server.db);
    expect(before).toMatchObject([{ d: { userId: assignee.id } }]);
    expect(audits(server.db)).toEqual([]);
    const task = server.db.getRow('tasks', id)!;
    server.db.writeRow('tasks', id, { ...task.d, status: 'COMPLETED' }, task.p, null);
    notify = vi.spyOn(notifications, 'writeNotification').mockImplementation(() => {
      throw new Error('closed-assignment rehearsal must never attempt notification delivery');
    });
    vi.setSystemTime(dueAt - 1);
    expect(sendDueReceiptEscalations(server.db)).toBe(0);
    expect(audits(server.db)).toEqual([]);
    expect(JSON.parse(server.db.getMeta(queue) || '[]')).toEqual(queued);

    vi.setSystemTime(dueAt);
    expect(sendDueReceiptEscalations(server.db)).toBe(0);
    expect(server.db.getMeta(queue)).toBe('[]');
    const skipped = audits(server.db);
    expect(skipped).toMatchObject([{ d: { actionType: 'RECEIPT_ESCALATION_SKIPPED', targetEntity: 'tasks',
      details: 'تغيّر التكليف أو انتهى أو سُحبت صلاحية الاطلاع عليه.' } }]);
    expect(notices(server.db)).toEqual(before);

    expect(sendDueReceiptEscalations(server.db)).toBe(0);
    expect(audits(server.db)).toEqual(skipped);
    server.db.close();
    const reopened = new NewsroomDatabase(server.dir, undefined, undefined, undefined, server.config.database.storedSecrets);
    try {
      expect(reopened.getMeta(queue)).toBe('[]');
      expect(sendDueReceiptEscalations(reopened)).toBe(0);
      expect(audits(reopened)).toEqual(skipped);
      expect(notices(reopened)).toEqual(before);
      expect(notify).not.toHaveBeenCalled();
    } finally { reopened.close(); }
  } finally { notify?.mockRestore(); vi.useRealTimers(); vi.unstubAllEnvs(); server.close(); }
});

it('uses a real handover receipt, stops on ambiguous supervisors, and waits for the receiving shift', async () => {
  const server = await createTestServer();
  const clock = new Date('2026-10-11T18:55:00.000Z'); // 21:55 in Gaza, before NIGHT.
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', JSON.stringify([{ kind: 'handover', stationId: 'gaza', departmentId: 'newsroom', graceMinutes: 5 }]));
  try {
    clearSeedGuestBookings(server.db);
    const author = await loginAgent(server.app, 'admin@akhbar.tv');
    const recipient = await loginAgent(server.app, 'journalist@akhbar.tv');
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'Asia/Gaza' }, settings.p, null);
    for (const id of ['usr-1', 'usr-2', 'usr-3', 'usr-4']) {
      const user = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...user.d, stationId: 'gaza', departmentId: 'newsroom',
        ...(id === 'usr-4' ? { customPermissions: ['handover.view', 'handover.manage'] } : {}) }, user.p, null);
    }
    const putOnRoster = (id: string, userId: string, isLead: boolean) => server.db.writeRow('roster', id, {
      id, userId, isLead, departmentId: 'newsroom', date: '2026-10-11', shift: 'NIGHT', startTime: '22:00', endTime: '06:00',
    }, 0, null);
    putOnRoster('receipt-escalation-recipient', 'usr-3', false);
    putOnRoster('receipt-escalation-lead', 'usr-2', true);
    const publish = async (id: string) => {
      const post = (path: string, body: unknown) => author.post('/api/v1/shift-handovers' + path).set('X-NRCS-Client', 'web').send(body as object);
      const draft = await post('', { id, schemaVersion: 1, departmentId: 'newsroom', sourceDate: '2026-10-11',
        sourceShift: 'EVENING', recipientDate: '2026-10-11', recipientShift: 'NIGHT', recipientUserId: 'usr-3', title: id, note: 'Private handover note', references: [] }).expect(200);
      await post(`/${id}/publish`, { baseV: draft.body.row.v }).expect(200);
    };
    await publish('escalation-handover-received');
    await recipient.post('/api/v1/shift-handovers/escalation-handover-received/acknowledge').set('X-NRCS-Client', 'web').send({}).expect(200);
    await publish('escalation-handover-unreceived');
    const run = () => executeScheduledWrites(server.db, { job: 'workReminders' });
    const notices = () => server.db.listCollection('notifications').filter(row => row.d.inAppOnly);
    vi.setSystemTime(new Date('2026-10-11T19:04:59Z'));
    run(); expect(notices()).toEqual([]);
    vi.setSystemTime(new Date('2026-10-11T19:05:00Z'));
    run(); expect(notices()).toMatchObject([{ d: { userId: 'usr-2', linkUrl: '/roster/handover/escalation-handover-unreceived' } }]);
    expect(JSON.stringify(notices())).not.toContain('Private handover note');

    await publish('escalation-handover-ambiguous');
    putOnRoster('receipt-escalation-second-lead', 'usr-4', true);
    vi.setSystemTime(new Date('2026-10-11T19:10:00Z'));
    run();
    expect(notices()).toHaveLength(1);
    expect(server.db.listCollection('auditLogs').filter(row => row.d.targetId === 'escalation-handover-ambiguous' &&
      row.d.actionType === 'RECEIPT_ESCALATION_SKIPPED')).toHaveLength(1);
  } finally { vi.useRealTimers(); vi.unstubAllEnvs(); server.close(); }
});
