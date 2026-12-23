import * as webpush from 'web-push';
vi.mock('web-push', async original => ({ ...await original<typeof import('web-push')>() }));
import { expect, it, vi } from 'vitest';
import { createTestServer } from '../helpers';
import { deliverPending } from '../../src/server/delivery';
import { writeNotification } from '../../src/server/notifications';
import { NewsroomDatabase } from '../../src/server/db';
import { notificationAddress } from '../../src/services/router';
import { defaultPrefs, prefsError } from '../../src/shared/notifications';

it('validates the quiet-push mode only for the account owning those preferences', () => {
  const prefs = { ...defaultPrefs('a'), quietFrom: '22:00', quietTo: '06:00' };
  expect(prefsError(prefs, 'a')).toBeNull();
  expect(prefsError({ ...prefs, quietPushMode: 'digest' }, 'a')).toBeNull();
  expect(prefsError({ ...prefs, quietPushMode: 'digest' }, 'b')).not.toBeNull();
  expect(prefsError({ ...prefs, quietPushMode: 'anything' }, 'a')).not.toBeNull();
});

it('persists an opt-in overnight digest, keeping urgent/default behavior and revalidating records at release', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
  let reopened: NewsroomDatabase | undefined;
  try {
    const midnight = Date.UTC(2026, 11, 9, 0, 0);
    const beforeMidnight = midnight - 60_000;
    const wake = midnight + 6 * 3600_000;
    // Queue decisions use the supplied instant; transport TTL uses the wall clock.
    // Simulate both together without replacing the I/O timers needed by PostgreSQL.
    vi.useFakeTimers({ toFake: ['Date'] });
    const deliverAt = (store: NewsroomDatabase, now: number) => {
      vi.setSystemTime(now);
      return deliverPending(store, config, now);
    };
    const prefs = (id: string, quietPushMode?: 'digest' | 'skip') => ({
      ...defaultPrefs(id), quietFrom: '22:00', quietTo: '06:00', quietPushMode,
    });
    const cfg = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', cfg.id, { ...cfg.d, defaultTimezone: 'UTC' }, cfg.p, null);
    for (const id of ['usr-1', 'usr-6', 'usr-2']) {
      db.savePushSubscription(id, { endpoint: 'https://fcm.googleapis.com/push/' + id, p256dh: 'key', auth: 'auth' }, 'test');
      db.writeRow('notificationPrefs', id, prefs(id, id === 'usr-2' ? undefined : 'digest'), 0, null);
    }
    await deliverAt(db, beforeMidnight);
    const enqueue = (id: string, userId: string, extra = {}) => writeNotification(db, {
      userId, title: 'Hidden title', message: 'Confidential body', category: 'diary', ...extra,
    }, { id, createdAt: new Date(beforeMidnight - 1000).toISOString() });
    enqueue('digest-short', 'usr-6');
    enqueue('digest-other', 'usr-6');
    enqueue('digest-private-other-user', 'usr-1');
    enqueue('digest-default-skipped', 'usr-2');
    enqueue('digest-urgent', 'usr-6', { urgent: true });
    enqueue('digest-read', 'usr-6');
    enqueue('digest-disabled-category', 'usr-6', { category: 'news' });
    enqueue('digest-protected-group', 'usr-6', { category: 'message', senderId: 'usr-1', linkUrl: '/messages/grp%3Adigest-private' });
    const group = { id: 'digest-private', memberIds: ['usr-6', 'usr-1'], name: 'Hidden conversation' };
    db.writeRow('conversations', group.id, group, 0, null);
    expect(await deliverAt(db, beforeMidnight)).toEqual({ push: 1, email: 0, skipped: 1 });
    expect(push.mock.calls[0][0].endpoint).toBe('https://fcm.googleapis.com/push/usr-6');
    expect(JSON.parse(String(push.mock.calls[0][1]))).toMatchObject({ urgent: true, expiresAt: beforeMidnight + 3599_000 });
    expect(push.mock.calls[0][2]).toMatchObject({ TTL: 3599, urgency: 'high' });
    expect(db.pendingQuietPushUsers(new Date(beforeMidnight).toISOString()).sort()).toEqual(['usr-1', 'usr-6']);
    db.deferQuietPush('usr-6', 'digest-short', new Date(wake + 60_000).toISOString());

    const read = db.getRow('notifications', 'digest-read')!;
    db.writeRow('notifications', read.id, { ...read.d, isRead: true }, read.p, null);
    db.writeRow('conversations', group.id, { ...group, memberIds: ['usr-1'] }, 0, null);
    db.writeRow('notificationPrefs', 'usr-6', { ...prefs('usr-6', 'digest'), channels: { news: { push: false } } }, 0, null);

    // Reopen the same durable store and schema in both engine jobs; no stale in-memory queue may be used.
    const postgres = db.engine === 'postgresql';
    const { postgresSchema, postgresUrl, storedSecrets } = config.database;
    db.close();
    reopened = new NewsroomDatabase(server.dir,
      postgres ? { engine: 'postgresql', schema: postgresSchema } : undefined, postgresUrl, undefined, storedSecrets);
    expect(await deliverAt(reopened, wake - 1000)).toMatchObject({ push: 0 });
    expect(await deliverAt(reopened, wake)).toMatchObject({ push: 2 });
    const released = new Map(push.mock.calls.slice(1).map(call => [call[0].endpoint.split('/').at(-1), JSON.parse(String(call[1]))]));
    expect(notificationAddress(released.get('usr-6').url)).toBe('/alerts');
    const number = new Intl.NumberFormat('ar');
    expect(released.get('usr-6').body).toContain(number.format(2));
    expect(released.get('usr-1').body).toContain(number.format(1));
    expect(JSON.stringify([...released])).not.toMatch(/Hidden|Confidential|digest-short/);
    expect(await deliverAt(reopened, wake + 1000)).toMatchObject({ push: 0 });
    expect(reopened.getRow('notifications', 'digest-short')?.d?.isRead).toBe(false);
    expect(reopened.getRow('notifications', 'digest-read')?.d?.isRead).toBe(true);
  } finally {
    vi.useRealTimers();
    reopened?.close();
    push.mockRestore();
    server.close();
  }
});

it('expires old claims, discards opted-out references, and never retries an ambiguous provider response', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  const push = vi.spyOn(webpush, 'sendNotification').mockRejectedValue(new Error('ambiguous network outcome'));
  try {
    const now = Date.now();
    await deliverPending(db, config, now);
    for (const [userId, quietPushMode] of [['usr-1', 'skip'], ['usr-6', 'digest']] as const) {
      db.writeRow('notificationPrefs', userId, { ...defaultPrefs(userId), quietPushMode }, 0, null);
      db.savePushSubscription(userId, { endpoint: 'https://fcm.googleapis.com/push/' + userId, p256dh: 'key', auth: 'auth' }, 'test');
    }
    for (const [id, userId, expires] of [['old', 'usr-6', now - 1000], ['no-consent', 'usr-1', now + 1000], ['ambiguous', 'usr-6', now + 10_000]] as const) {
      writeNotification(db, { userId, title: 'Private', message: 'Private', category: 'diary' }, { id, createdAt: new Date(now - 2 * 3600_000).toISOString() });
      db.deferQuietPush(userId, id, new Date(expires).toISOString());
    }
    expect(await deliverPending(db, config, now)).toMatchObject({ push: 0 });
    expect(push.mock.calls).toHaveLength(1);
    expect(push.mock.calls[0][0].endpoint).toContain('usr-6');
    expect(await deliverPending(db, config, now + 1000)).toMatchObject({ push: 0 });
    expect(push.mock.calls).toHaveLength(1);
    expect(db.pendingQuietPushUsers(new Date(now + 1000).toISOString())).toEqual([]);
  } finally {
    push.mockRestore();
    server.close();
  }
});

it('holds through both occurrences of a repeated local hour and releases once after quiet hours', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
  try {
    const cfg = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', cfg.id, { ...cfg.d, defaultTimezone: 'America/New_York' }, cfg.p, null);
    db.writeRow('notificationPrefs', 'usr-6', {
      ...defaultPrefs('usr-6'), quietPushMode: 'digest', quietFrom: '00:30', quietTo: '02:00',
    }, 0, null);
    db.savePushSubscription('usr-6', { endpoint: 'https://fcm.googleapis.com/push/dst', p256dh: 'key', auth: 'auth' }, 'test');
    const first = Date.parse('2026-11-01T05:15:00Z');
    const repeated = Date.parse('2026-11-01T06:15:00Z');
    const outside = Date.parse('2026-11-01T07:00:00Z');
    await deliverPending(db, config, first);
    writeNotification(db, { userId: 'usr-6', category: 'diary', title: 'Private', message: 'Private' }, {
      id: 'dst-quiet', createdAt: new Date(first - 60_000).toISOString(),
    });
    expect(await deliverPending(db, config, first)).toMatchObject({ push: 0 });
    expect(await deliverPending(db, config, repeated)).toMatchObject({ push: 0 });
    expect(await deliverPending(db, config, outside)).toMatchObject({ push: 1 });
    expect(await deliverPending(db, config, outside + 1000)).toMatchObject({ push: 0 });
    expect(push.mock.calls).toHaveLength(1);
  } finally {
    push.mockRestore();
    server.close();
  }
});

it('never sends or counts an in-app-only escalation in a later quiet-hours digest', async () => {
  const server = await createTestServer();
  const { db, config } = server;
  const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
  try {
    const userId = 'usr-6';
    const now = Date.parse('2026-12-09T08:00:00Z');
    await deliverPending(db, config, now);
    db.writeRow('notificationPrefs', userId, { ...defaultPrefs(userId), quietPushMode: 'digest' }, 0, null);
    db.savePushSubscription(userId, { endpoint: 'https://fcm.googleapis.com/push/escalation-no-outbound', p256dh: 'key', auth: 'auth' }, 'test');
    const nid = 'internal-escalation-no-delivery';
    writeNotification(db, { userId, category: 'diary', title: 'In-app hint', message: 'In-app only', inAppOnly: true },
      { id: nid, createdAt: new Date(now - 1_000).toISOString() });
    expect(await deliverPending(db, config, now)).toMatchObject({ push: 0, email: 0 });
    // Even a persisted older reference cannot escape the current record's in-app scope.
    db.deferQuietPush(userId, nid, new Date(now + 5_000).toISOString());
    expect(await deliverPending(db, config, now + 1_000)).toMatchObject({ push: 0, email: 0 });
    expect(db.pendingQuietPushUsers(new Date(now + 1_000).toISOString())).toEqual([]);
    expect(push).not.toHaveBeenCalled();
    expect(db.getRow('notifications', nid)?.d.inAppOnly).toBe(true);
  } finally {
    push.mockRestore();
    server.close();
  }
});
