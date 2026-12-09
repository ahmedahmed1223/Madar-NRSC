import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { writeNotification } from '../../src/server/notifications';

it('accepts one explicit receipt from the current authorized recipient, never from generic read or another account', async () => {
  const server = await createTestServer();
  try {
    const reporter = await loginAgent(server.app, 'journalist@akhbar.tv');
    const admin = await loginAgent(server.app, 'admin@akhbar.tv');
    const id = 'urgent-receipt';
    const taskId = 'urgent-receipt-task';
    const linkUrl = '/tasks/' + taskId;
    const assigned = await admin.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send({ ops: [{
      c: 'tasks', op: 'upsert', id: taskId, d: { id: taskId, title: 'urgent', status: 'TODO', priority: 'CRITICAL', assigneeId: 'usr-3' },
    }] }).expect(200);
    expect(assigned.body.results[0]).toMatchObject({ ok: true });
    expect(server.db.listCollection('notifications').filter(row => row.d.linkUrl === linkUrl)).toMatchObject([
      { d: { userId: 'usr-3', category: 'assignment', urgent: true } },
    ]);
    for (const [noticeId, urgent] of [[id, true], ['ordinary-receipt', false]] as const) {
      writeNotification(server.db, { userId: 'usr-3', title: noticeId, message: '', category: 'assignment', urgent, linkUrl },
        { id: noticeId, createdAt: new Date().toISOString() });
    }
    const post = (agent = reporter, noticeId = id, data = {}) => agent.post('/api/v1/notifications/' + noticeId + '/acknowledge').set('X-NRCS-Client', 'web').send(data);
    expect((await post(admin)).status).toBe(404);
    expect((await post(reporter, 'ordinary-receipt')).status).toBe(404);
    expect((await post(reporter, id, { acknowledgedAt: '2026-01-01' })).status).toBe(400);
    const row = server.db.getRow('notifications', id)!;
    const write = async (d: unknown, agent = reporter, version = row.v) => (await agent.post('/api/v1/data/sync').set('X-NRCS-Client', 'web')
      .send({ ops: [{ c: 'notifications', id, op: 'upsert', baseV: version, d }] })).body.results[0];
    expect((await write({ ...row.d, isRead: true })).code).toBe('FORBIDDEN');
    expect((await write({ ...row.d, acknowledgedAt: '2026-01-01' }, admin)).code).toBe('FORBIDDEN');
    const [first, concurrent] = await Promise.all([post().expect(200), post().expect(200)]);
    const receipt = first.body.data;
    expect(concurrent.body.data).toEqual(receipt);
    expect(receipt).toMatchObject({ id, userId: 'usr-3' });
    expect(Number.isFinite(Date.parse(receipt.acknowledgedAt))).toBe(true);
    expect((await post().expect(200)).body.data).toEqual(receipt);
    expect(server.db.listCollection('auditLogs').filter(row => row.d.targetId === id && row.d.actionType === 'NOTIFICATION_ACKNOWLEDGED')).toHaveLength(1);
    const settled = server.db.getRow('notifications', id)!;
    expect(settled).toMatchObject({ v: row.v + 1, d: { isRead: true, acknowledgedAt: receipt.acknowledgedAt } });
    expect((await write({ ...settled.d, acknowledgedAt: null }, reporter, settled.v)).code).toBe('FORBIDDEN');
    const person = server.db.getRow('users', 'usr-3')!;
    server.db.writeRow('users', person.id, { ...person.d, customPermissions: ['!tasks.view', '!tasks.create_assign'] }, person.p, null);
    expect((await post()).status).toBe(404);
    server.db.writeRow('users', person.id, person.d, person.p, null);
    const task = server.db.getRow('tasks', taskId)!;
    server.db.writeRow('tasks', taskId, { ...task.d, assigneeId: 'usr-2' }, task.p, null);
    expect((await post()).status).toBe(404);
    expect(server.db.getRow('notifications', id)?.v).toBe(settled.v);
  } finally { server.close(); }
});
