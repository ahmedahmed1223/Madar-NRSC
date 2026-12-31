import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestServer } from '../helpers';
import { runScheduledWrites } from '../../src/server/scheduledBusinessWrites';
import { stampBulletinMediaReview } from '../../src/server/bulletinMediaReview';
import { deliverPending, initializeNotificationDelivery } from '../../src/server/delivery';
import { writeNotification } from '../../src/server/notifications';
import type { BulletinStory } from '../../src/shared/bulletins';

// Only the external boundaries are fake. No socket, VAPID identity or real recipient.
const transport = vi.hoisted(() => ({ push: vi.fn(), mail: vi.fn(), options: [] as unknown[] }));
vi.mock('nodemailer', () => ({ default: { createTransport: (options: unknown) => { transport.options.push(options); return { sendMail: transport.mail }; } } }));
vi.mock('web-push', () => ({
  generateVAPIDKeys: () => ({ publicKey: 'test', privateKey: 'test' }),
  sendNotification: transport.push,
}));

let fixture: Awaited<ReturnType<typeof createTestServer>>;
const past = '2020-01-01T12:00:00.000Z';
const future = '2099-01-01T12:00:00.000Z';
beforeEach(async () => {
  transport.push.mockReset().mockResolvedValue({ statusCode: 201 });
  transport.mail.mockReset().mockResolvedValue({ accepted: ['test@example.invalid'] });
  fixture = await createTestServer({ NOTIFY_DELIVERY_SECONDS: '0', SMTP_HOST: 'smtp.example.invalid' });
});
afterEach(() => {
  vi.restoreAllMocks();
  fixture.close();
});

function notificationFixture(secondDevice = false) {
  const { db, config } = fixture;
  const userId = 'usr-6';
  const endpoint = 'https://fcm.googleapis.com/push/test-only';
  const other = 'https://fcm.googleapis.com/push/test-second';
  db.writeRow('notificationPrefs', userId, { id: userId, userId,
    channels: { system: { push: true, email: true } }, watchWords: [], flashAlerts: false }, 0, null);
  for (const url of secondDevice ? [endpoint, other] : [endpoint]) {
    db.savePushSubscription(userId, { endpoint: url, p256dh: 'test', auth: 'test' }, 'test');
  }
  initializeNotificationDelivery(db);
  const now = Date.now();
  return {
    db, config, other,
    notify: (title: string) => writeNotification(db, { userId, title, message: 'اختبار', category: 'system' }),
    deliver: (minutes = 0) => deliverPending(db, config, now + minutes * 60_000),
    subjects: () => transport.mail.mock.calls.map(([mail]) => mail.subject),
    events: (url = endpoint) => transport.push.mock.calls.filter(([subscription]) => subscription.endpoint === url)
      .map(([, payload]) => JSON.parse(payload).eventId),
  };
}

async function replay(job: 'publishNews' | 'personalReminders' | 'bulletinMedia') {
  const tick = () => runScheduledWrites(fixture.db, { job });
  await Promise.all([tick(), tick()]);
  await tick();
}

describe('periodic job effects after overlap and replay', () => {
  it('commits one publication, one workflow transition, one history and one audit without bypassing embargoes', async () => {
    const { db } = fixture;
    for (const id of ['due-story', 'held-story']) {
      db.writeRow('news', id, { id, title: 'خبر اختبار', authorId: 'usr-3', status: 'SCHEDULED',
        scheduledDate: past, embargoUntil: id === 'held-story' ? future : undefined, workflowLogs: [] }, 0, null);
    }
    await replay('publishNews');
    const published = db.getRow('news', 'due-story')!;
    expect(published.d).toMatchObject({ status: 'PUBLISHED', publishedById: 'system',
      workflowLogs: [{ fromStatus: 'SCHEDULED', toStatus: 'PUBLISHED' }] });
    expect(published.v).toBe(2);
    expect(db.listHistory('news', 'due-story')).toHaveLength(1);
    expect(db.listCollection('auditLogs').filter(row => row.d.actionType === 'PUBLISH' && row.d.targetId === 'due-story')).toHaveLength(1);
    expect(db.getRow('news', 'held-story')?.d.status).toBe('SCHEDULED');
    expect(db.listHistory('news', 'held-story')).toHaveLength(0);
  });

  it('persists one private reminder per due instant and accepts a newly scheduled reminder', async () => {
    const { db } = fixture;
    const id = 'remind-owner';
    const task = { id, title: 'مهمة اختبار', ownerId: 'usr-3', completed: false, reminderAt: past, reminderSentFor: null };
    db.writeRow('personalTasks', id, task, 0, null);
    const sent = () => db.listCollection('notifications').filter(r => r.d.linkUrl === '/personal-tasks/' + id);
    await replay('personalReminders');
    expect(sent()).toMatchObject([{ d: { userId: task.ownerId, category: 'personal-task' } }]);
    expect(db.getRow('personalTasks', id)?.d.reminderSentFor).toBe(past);
    const changed = '2020-01-02T12:00:00.000Z';
    db.writeRow('personalTasks', id, { ...task, reminderAt: changed }, 0, null);
    await replay('personalReminders');
    expect(sent()).toHaveLength(2);
    expect(db.getRow('personalTasks', id)?.d.reminderSentFor).toBe(changed);
  });

  it('finishes each due media preview once and leaves the editorial story in draft', async () => {
    const { db } = fixture;
    const bulletinId = 'preview-bulletin', clipMediaId = 'test-clip';
    db.writeRow('bulletins', bulletinId, { id: bulletinId, date: '2030-01-02', startTime: '09:00' }, 0, null);
    db.insertUpload({ id: clipMediaId, storedName: 'test.mp4', originalName: 'test.mp4', scope: 'media',
      mimeType: 'video/mp4', sizeBytes: 12, uploadedBy: 'usr-3', createdAt: past });
    db.writeRow('media', clipMediaId, { id: clipMediaId, title: clipMediaId, mediaType: 'VIDEO',
      durationSeconds: 30, url: '/api/v1/media/files/' + clipMediaId }, 0, null);
    for (const id of ['ready', 'invalid', 'future']) {
      const story = stampBulletinMediaReview(db, undefined, {
        id, bulletinId, clipMediaId, type: 'PKG', status: 'DRAFT', clipSeconds: id === 'invalid' ? 0 : 30,
        slug: 'قصة اختبار', script: '', rank: 100,
      } as BulletinStory);
      expect(story.mediaReview?.state).toBe('PREVIEW');
      db.writeRow('bulletinStories', id, { ...story, mediaReview: { ...story.mediaReview,
        startedAt: past, deadlineAt: id === 'future' ? future : past } }, 0, null);
    }
    await replay('bulletinMedia');
    expect(db.getRow('bulletinStories', 'ready')?.d).toMatchObject({
      status: 'DRAFT', mediaReview: { state: 'APPROVED', decision: 'AUTOMATIC' },
    });
    expect(db.getRow('bulletinStories', 'invalid')?.d.mediaReview.state).toBe('REPLACEMENT');
    expect(db.getRow('bulletinStories', 'future')?.d.mediaReview.state).toBe('PREVIEW');
    for (const id of ['ready', 'invalid']) expect(db.listHistory('bulletinStories', id)).toHaveLength(1);
    expect(db.listHistory('bulletinStories', 'future')).toHaveLength(0);
  });

  it.each(['after push', 'after batch'])('retries an interruption %s without duplicating accepted channels or losing later notifications', async stage => {
    const { db, config, notify } = notificationFixture();
    const first = notify('first');
    const second = notify('second');
    const persist = db.setMeta.bind(db);
    const fault = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      if (key === 'notify_delivery_rev') throw new Error('interrupted checkpoint');
      persist(key, value);
      if (key === 'notify_delivery_accepted' && stage === 'after push') throw new Error('interrupted checkpoint');
    });
    const run = deliverPending(db, config);
    expect(deliverPending(db, config)).toBe(run);
    await expect(run).rejects.toThrow('interrupted checkpoint');
    fault.mockRestore();
    expect(transport.mail).toHaveBeenCalledTimes(stage === 'after push' ? 0 : 2);
    expect(transport.push).toHaveBeenCalledTimes(stage === 'after push' ? 1 : 2);
    const last = notify('last');
    await Promise.all([deliverPending(db, config), deliverPending(db, config)]);
    await deliverPending(db, config);
    expect(transport.push.mock.calls.map(([, payload]) => JSON.parse(payload).eventId)).toEqual([first, second, last]);
    expect(transport.mail.mock.calls.map(([mail]) => mail.subject)).toEqual(['مدار: first', 'مدار: second', 'مدار: last']);
  });

  it('rolls the accepted channels forward across the 200-row boundary after losing the second cursor', async () => {
    const { db, notify, deliver, subjects, events } = notificationFixture();
    db.transaction(() => {
      for (let i = 0; i < 199; i++) {
        writeNotification(db, { userId: 'usr-6', title: 'bell only', message: '', category: 'system', inAppOnly: true });
      }
    });
    const titles = ['last in first batch', 'second-a', 'second-b', 'second-c', 'second-d', 'second-e'];
    const ids = titles.map(notify);
    const persist = db.setMeta.bind(db);
    let checkpoints = 0;
    const fault = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      if (key === 'notify_delivery_rev' && ++checkpoints === 2) throw new Error('lost second cursor');
      persist(key, value);
    });
    await expect(deliver()).rejects.toThrow('lost second cursor');
    fault.mockRestore();
    expect(events()).toEqual(ids);
    titles.push('new after interruption');
    ids.push(notify('new after interruption'));
    await deliver(2);
    await deliver(4);
    expect(events()).toEqual(ids);
    expect(subjects()).toEqual(titles.map(title => 'مدار: ' + title));
  });

  it('makes progress on a due retry even when the new notification backlog exceeds the scan budget', async () => {
    const { db, notify, deliver, subjects, events } = notificationFixture();
    const initial = notify('deferred');
    transport.mail.mockRejectedValueOnce({ responseCode: 451 });
    await deliver();
    expect(subjects()).toEqual(['مدار: deferred']);
    expect(events()).toEqual([initial]);

    db.transaction(() => {
      for (let i = 0; i < 1600; i++) {
        writeNotification(db, { userId: 'usr-6', title: 'bell only', message: '', category: 'system', inAppOnly: true });
      }
    });
    const late = notify('late');
    const before = Number(db.getMeta('notify_delivery_rev'));
    const allChanges = db.collectionChangesSince('notifications', before, 2000);
    expect(allChanges).toHaveLength(1601);

    await deliver(2);
    expect(Number(db.getMeta('notify_delivery_rev'))).toBe(allChanges[799].rev);
    expect(subjects()).toEqual(['مدار: deferred', 'مدار: deferred']);
    expect(events()).toEqual([initial]);
    expect(db.listMetadataWithPrefix('notify_delivery_retry/')).toEqual([]);
    await deliver(3);
    expect(Number(db.getMeta('notify_delivery_rev'))).toBe(allChanges[1599].rev);
    await deliver(4);
    expect(Number(db.getMeta('notify_delivery_rev'))).toBe(allChanges[1600].rev);
    expect(subjects()).toEqual(['مدار: deferred', 'مدار: deferred', 'مدار: late']);
    expect(events()).toEqual([initial, late]);
    await deliver(5);
    expect(events()).toEqual([initial, late]);
  });

  it('checkpoints the last complete notification when the new scan time slice expires partway through a batch', async () => {
    const { db, notify, deliver, events, subjects } = notificationFixture();
    const first = notify('slow');
    const later = notify('next');
    const [firstChange] = db.collectionChangesSince('notifications', Number(db.getMeta('notify_delivery_rev')), 200);
    let elapsed = 0;
    const timer = vi.spyOn(performance, 'now').mockImplementation(() => elapsed);
    transport.push.mockImplementationOnce(async () => {
      elapsed = 10_001;
      return { statusCode: 201 };
    });
    try {
      await deliver();
      expect(Number(db.getMeta('notify_delivery_rev'))).toBe(firstChange.rev);
      expect(events()).toEqual([first]);
      expect(subjects()).toEqual(['مدار: slow']);
    } finally { timer.mockRestore(); }
    await deliver(1);
    expect(events()).toEqual([first, later]);
    expect(subjects()).toEqual(['مدار: slow', 'مدار: next']);
  });

  it('stops on a subscription re-read outage, then retries the unread notification and its successor', async () => {
    const { db, notify, deliver, subjects, events } = notificationFixture();
    const first = notify('first');
    const next = notify('next');
    const before = db.getMeta('notify_delivery_rev');
    const read = db.listPushSubscriptions.bind(db);
    const fault = vi.spyOn(db, 'listPushSubscriptions').mockImplementationOnce(read)
      .mockImplementationOnce(() => { throw new Error('device read interrupted'); });
    await expect(deliver()).rejects.toThrow('device read interrupted');
    fault.mockRestore();
    expect(db.getMeta('notify_delivery_rev')).toBe(before);
    expect(events()).toEqual([]);
    await deliver(2);
    await deliver(4);
    expect(events()).toEqual([first, next]);
    expect(subjects()).toEqual(['مدار: first', 'مدار: next']);
  });

  it('retries only the temporary SMTP 451 rejection and processes the next notification in the same pass', async () => {
    const { notify, deliver, subjects, events } = notificationFixture();
    const first = notify('first');
    const next = notify('next');
    transport.mail.mockRejectedValueOnce(Object.assign(new Error('try later'), { responseCode: 451 }));
    await deliver();
    expect(subjects()).toEqual(['مدار: first', 'مدار: next']);
    expect(events()).toEqual([first, next]);
    await deliver(2);
    expect(subjects()).toEqual(['مدار: first', 'مدار: next', 'مدار: first']);
    await deliver(4);
    expect(transport.mail).toHaveBeenCalledTimes(3);
    expect(events()).toEqual([first, next]);
  });

  it('does not leave a second retry behind if recording the initial SMTP 451 rejection is interrupted', async () => {
    const { db, notify, deliver, subjects, events } = notificationFixture();
    const id = notify('deferred');
    transport.mail.mockRejectedValueOnce(Object.assign(new Error('try later'), { responseCode: 451 }));
    const persist = db.setMeta.bind(db);
    const fault = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      if (key === 'notify_delivery_accepted' && transport.mail.mock.calls.length) throw new Error('lost deferral checkpoint');
      persist(key, value);
    });
    await expect(deliver()).rejects.toThrow('lost deferral checkpoint');
    fault.mockRestore();
    expect(subjects()).toEqual(['مدار: deferred']);
    // The provider explicitly rejected the first attempt. Only one retry can
    // succeed, even if an interrupted scan competes with a scheduled retry.
    await deliver(2);
    await deliver(4);
    expect(subjects()).toEqual(['مدار: deferred', 'مدار: deferred']);
    expect(events()).toEqual([id]);
  });

  it('retries a 503 only for the affected device without blocking later pushes or repeating email', async () => {
    const { other, notify, deliver, subjects, events } = notificationFixture(true);
    const first = notify('first');
    const next = notify('next');
    let rejected = false;
    transport.push.mockImplementation(async ({ endpoint }, payload) => {
      if (!rejected && endpoint === other && JSON.parse(payload).eventId === first) {
        rejected = true;
        throw Object.assign(new Error('temporarily unavailable'), { statusCode: 503 });
      }
      return { statusCode: 201 };
    });
    await deliver();
    expect(rejected).toBe(true);
    expect(events()).toEqual([first, next]);
    expect(events(other)).toEqual([first, next]);
    expect(subjects()).toEqual(['مدار: first', 'مدار: next']);
    await deliver(2);
    expect(events(other)).toEqual([first, next, first]);
    await deliver(4);
    expect(events()).toEqual([first, next]);
    expect(events(other)).toEqual([first, next, first]);
    expect(subjects()).toEqual(['مدار: first', 'مدار: next']);
  });

  it('drops retries after the notification was read and does not retain delivery addresses', async () => {
    const { db, notify, deliver } = notificationFixture();
    const id = notify('private-notice');
    transport.push.mockRejectedValueOnce({ statusCode: 503 });
    transport.mail.mockRejectedValueOnce({ responseCode: 451 });
    await deliver();
    const retries = db.listMetadataWithPrefix('notify_delivery_retry/');
    expect(retries).toHaveLength(2);
    expect(JSON.stringify(retries)).not.toMatch(/private-notice|fcm\.googleapis|@|usr-6/);
    const notice = db.getRow('notifications', id)!.d;
    db.writeRow('notifications', id, { ...notice, isRead: true }, 0, null);
    await deliver(2);
    expect(db.listMetadataWithPrefix('notify_delivery_retry/')).toEqual([]);
    expect(transport.push).toHaveBeenCalledTimes(1);
    expect(transport.mail).toHaveBeenCalledTimes(1);
  });

  it('bounds SMTP transport waits while not retrying an unknown acceptance', async () => {
    const { db, notify, deliver, events, subjects } = notificationFixture();
    const first = notify('unknown');
    const next = notify('following');
    transport.mail.mockRejectedValueOnce(Object.assign(new Error('SMTP response timed out'), { code: 'ETIMEDOUT' }));
    await deliver();
    expect(transport.options).toContainEqual(expect.objectContaining({
      connectionTimeout: 10_000, greetingTimeout: 10_000, socketTimeout: 30_000, dnsTimeout: 10_000,
    }));
    expect(subjects()).toEqual(['مدار: unknown', 'مدار: following']);
    expect(events()).toEqual([first, next]);
    expect(db.listMetadataWithPrefix('notify_delivery_retry/')).toEqual([]);
    await deliver(2);
    expect(subjects()).toEqual(['مدار: unknown', 'مدار: following']);
    expect(events()).toEqual([first, next]);
  });

  it('backs off and stops after five retries, even while the SMTP server keeps rejecting', async () => {
    const { db, notify, deliver } = notificationFixture();
    notify('temporary');
    transport.mail.mockRejectedValue({ responseCode: 451 });
    for (const minute of [0, 1, 2, 3, 7, 15, 31, 32, 51]) await deliver(minute);
    expect(transport.mail).toHaveBeenCalledTimes(6);
    expect(transport.push).toHaveBeenCalledTimes(1);
    expect(db.listMetadataWithPrefix('notify_delivery_retry/')).toEqual([]);
  });

  it('preserves the recorded push and later work when SMTP accepts but its receipt cannot be persisted', async () => {
    const { db, notify, deliver, subjects, events } = notificationFixture();
    const first = notify('first');
    const next = notify('next');
    const persist = db.setMeta.bind(db);
    const fault = vi.spyOn(db, 'setMeta').mockImplementation((key, value) => {
      if (key === 'notify_delivery_accepted' && transport.mail.mock.calls.length) throw new Error('lost SMTP receipt');
      persist(key, value);
    });
    await expect(deliver()).rejects.toThrow('lost SMTP receipt');
    fault.mockRestore();
    expect(events()).toEqual([first]);
    expect(subjects()).toEqual(['مدار: first']);
    await deliver(2);
    // SMTP acceptance and the local receipt cannot be committed atomically. Only
    // this unrecorded acceptance may repeat. Recorded channels must remain stable.
    const recovered = subjects();
    expect([['مدار: first', 'مدار: next'], ['مدار: first', 'مدار: first', 'مدار: next']]).toContainEqual(recovered);
    await deliver(4);
    expect(subjects()).toEqual(recovered);
    expect(events()).toEqual([first, next]);
  });
});
