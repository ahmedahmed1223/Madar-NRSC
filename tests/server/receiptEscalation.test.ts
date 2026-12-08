import { expect, it, vi } from 'vitest';
import { NewsroomDatabase } from '../../src/server/db';
import { executeScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { createTestServer, loginAgent } from '../helpers';

it('escalates only new opted-in unacknowledged urgent assignments once to the current scoped lead', async () => {
  const server = await createTestServer();
  const clock = new Date('2026-10-11T20:58:00.000Z'); // Gaza: 23:58; next evaluation crosses midnight.
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', '');
  try {
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const worker = await loginAgent(server.app, 'journalist@akhbar.tv');
    const station = 'gaza';
    const departmentId = 'newsroom';
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', settings.id, { ...settings.d, defaultTimezone: 'Asia/Gaza' }, settings.p, null);
    for (const [id, stationId] of [['usr-1', 'beirut'], ['usr-2', station], ['usr-3', station]]) {
      const user = server.db.getRow('users', id)!;
      server.db.writeRow('users', id, { ...user.d, stationId, departmentId }, user.p, null);
    }
    const task = async (id: string) => {
      const result = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
        c: 'tasks', op: 'upsert', id, d: { id, title: id, status: 'TODO', assigneeId: 'usr-3', priority: 'CRITICAL', departmentId, stationId: station },
      }] }).expect(200);
      expect(result.body.results[0]).toMatchObject({ ok: true });
      const notice = server.db.listCollection('notifications').find(row => row.d.linkUrl === `/tasks/${id}` && row.d.userId === 'usr-3');
      expect(notice).toBeDefined();
      return notice!.id;
    };
    await task('old-urgent-no-backlog');
    vi.stubEnv('MADAR_RECEIPT_ESCALATION', JSON.stringify([{ kind: 'assignment', stationId: station, departmentId, graceMinutes: 5 }]));
    const acknowledged = await task('new-urgent-acknowledged');
    await worker.post(`/api/v1/notifications/${acknowledged}/acknowledge`).set('X-NRCS-Client', 'web').send({}).expect(200);
    await task('new-urgent-reassigned');
    const moved = server.db.getRow('tasks', 'new-urgent-reassigned')!;
    server.db.writeRow('tasks', moved.id, { ...moved.d, assigneeId: 'usr-2' }, moved.p, null);
    await task('new-urgent-awaiting-receipt');
    const roster = (id: string, userId: string) => server.db.writeRow('roster', id, {
      id, departmentId, userId, date: '2026-10-11', shift: 'NIGHT', isLead: true, startTime: '22:00', endTime: '06:00',
    }, 0, null);
    roster('outside-station-lead', 'usr-1');
    const run = () => executeScheduledWrites(server.db, { job: 'workReminders' });
    const notices = () => server.db.listCollection('notifications').filter(row => row.d.inAppOnly);
    run();
    expect(notices()).toEqual([]);
    roster('new-on-duty-lead', 'usr-2');
    vi.setSystemTime(new Date(clock.getTime() + 5 * 60_000));
    run();
    expect(notices()).toMatchObject([{ d: { userId: 'usr-2', linkUrl: '/tasks/new-urgent-awaiting-receipt', inAppOnly: true } }]);
    run();
    expect(notices()).toHaveLength(1);
    const postgres = server.db.engine === 'postgresql';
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

it('uses a real handover receipt, stops on ambiguous supervisors, and waits for the receiving shift', async () => {
  const server = await createTestServer();
  const clock = new Date('2026-10-11T18:55:00.000Z'); // 21:55 in Gaza, before NIGHT.
  vi.useFakeTimers({ toFake: ['Date'], now: clock });
  vi.stubEnv('MADAR_RECEIPT_ESCALATION', JSON.stringify([{ kind: 'handover', stationId: 'gaza', departmentId: 'newsroom', graceMinutes: 5 }]));
  try {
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
