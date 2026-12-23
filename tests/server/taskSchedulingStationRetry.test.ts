import { expect, it, vi } from 'vitest';
import * as webpush from 'web-push';
vi.mock('web-push', async original => ({ ...await original<typeof import('web-push')>() }));
import { deliverPending } from '../../src/server/delivery';
import { runTaskScheduling } from '../../src/server/taskScheduling';
import { fromLocalInputValue } from '../../src/shared/dates';
import { createTestServer } from '../helpers';

it('A04 rechecks closed and rescheduled work on retry across two local calendars, even after both deadlines pass', async () => {
  const fixture = await createTestServer({ NOTIFY_DELIVERY_SECONDS: '0' });
  const { db, config, dir } = fixture;
  const stations = [
    { id: 'east', zone: 'Asia/Gaza', head: 'usr-1', day: '2030-01-16T00:' },
    { id: 'west', zone: 'Europe/London', head: 'usr-2', day: '2030-01-15T22:' },
  ];
  const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
  const threshold = Date.parse('2030-01-15T22:10:00Z');
  const later = Date.parse('2030-01-15T22:30:00Z');
  const clock = vi.spyOn(Date, 'now').mockReturnValue(threshold);
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, {
      ...settings.d, defaultTimezone: 'Asia/Gaza', taskWorkflow: { escalationMinutes: 10 },
      stations: stations.map(({ id }) => ({ id, name: id })),
      departments: stations.map(({ id, head }) => ({ id, name: id, headUserId: head, stationIds: [id] })),
    }, settings.p, null);
    for (const { id, head, day, zone } of stations) {
      const user = db.getRow('users', head)!;
      db.writeRow('users', head, { ...user.d, stationId: id, departmentId: id }, user.p, null);
      db.savePushSubscription(head, {
        endpoint: 'https://fcm.googleapis.com/push/synthetic-' + id, p256dh: 'key', auth: 'auth',
      }, 'test');
      const dueDate = fromLocalInputValue(day + '00', zone);
      expect(dueDate).toBe('2030-01-15T22:00:00.000Z');
      for (const taskId of [id + '-closed', id + '-moved']) {
        db.writeRow('tasks', taskId, { id: taskId, title: taskId, stationId: id, departmentId: id,
          dueDate, status: 'TODO', priority: 'URGENT' }, 0, null);
      }
    }
    await deliverPending(db, config, threshold - 1);
    const checkpoint = db.getMeta('notify_delivery_rev')!;
    const schedule = (time: number) => runTaskScheduling(db, dir, new Date(time)).escalated;
    expect(schedule(threshold - 1)).toBe(0);
    expect(schedule(threshold)).toBe(4);
    expect(schedule(threshold)).toBe(0);
    for (const { id, day, zone } of stations) {
      const closed = db.getRow('tasks', id + '-closed')!;
      db.writeRow('tasks', closed.id, { ...closed.d, status: 'COMPLETED' }, closed.p, null);
      const moved = db.getRow('tasks', id + '-moved')!;
      const dueDate = fromLocalInputValue(day + '20', zone);
      expect(dueDate).toBe('2030-01-15T22:20:00.000Z');
      db.writeRow('tasks', moved.id, { ...moved.d, dueDate, title: id + '-current' }, moved.p, null);
    }
    expect(await deliverPending(db, config, threshold + 1)).toMatchObject({ push: 0, email: 0, skipped: 4 });
    expect(push.mock.calls).toHaveLength(0);

    // Replay the unacknowledged scan from its last checkpoint. Old and new notices
    // are now both due, so the worker must check the exact deadline of each.
    db.setMeta('notify_delivery_rev', checkpoint);
    clock.mockReturnValue(later);
    expect(schedule(later - 1)).toBe(0);
    expect(schedule(later)).toBe(2);
    expect(schedule(later)).toBe(0);
    expect(await deliverPending(db, config, later)).toMatchObject({ push: 2, email: 0, skipped: 4 });
    expect(await deliverPending(db, config, later + 1)).toMatchObject({ push: 0, email: 0 });
    expect(push.mock.calls.map(([sub, raw]) => [sub.endpoint, JSON.parse(String(raw)).body]).sort()).toEqual([
      ['https://fcm.googleapis.com/push/synthetic-east', 'east-current'],
      ['https://fcm.googleapis.com/push/synthetic-west', 'west-current'],
    ]);
  } finally {
    clock.mockRestore();
    push.mockRestore();
    fixture.close();
  }
});
