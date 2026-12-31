import crypto from 'crypto';
import * as webpush from 'web-push';
vi.mock('web-push', async original => ({ ...await original<typeof import('web-push')>() }));
import http from 'http';
import https from 'https';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFileSync } from 'child_process';
import type { AddressInfo } from 'net';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { resolveTestOpenSSL } from '../fixtures/testOpenSSL';
import { deliverPending, notificationEmail, openUrl, stationMinutes } from '../../src/server/delivery';
import { writeNotification } from '../../src/server/notifications';

let server: Awaited<ReturnType<typeof createTestServer>>;
let receiver: https.Server;
let received: { headers: http.IncomingHttpHeaders; body: Buffer }[] = [];
let status = 201;
const endpoint = 'https://fcm.googleapis.com/push/abc';
let certificateDirectory: string;

beforeAll(async () => {
  const openssl = resolveTestOpenSSL();
  server = await createTestServer({ APP_URL: 'https://madar.example.com' });
  // web-push only speaks HTTPS: a throwaway self-signed receiver, trusted in this test process only.
  const dir = certificateDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'push-'));
  execFileSync(openssl, ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=127.0.0.1', '-keyout', path.join(dir, 'k.pem'), '-out', path.join(dir, 'c.pem')], { stdio: 'ignore' });
  receiver = https.createServer({ key: fs.readFileSync(path.join(dir, 'k.pem')), cert: fs.readFileSync(path.join(dir, 'c.pem')) }, (req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      received.push({ headers: req.headers, body: Buffer.concat(chunks) });
      res.statusCode = status;
      res.end();
    });
  });
  await new Promise<void>((r) => receiver.listen(0, '127.0.0.1', () => r()));
  // Keep provider validation and Web Push encoding real. Only route the test socket to our fixture.
  const request = https.request.bind(https);
  vi.spyOn(https, 'request').mockImplementation(((options: https.RequestOptions, callback: (res: http.IncomingMessage) => void) => {
    expect(options.hostname).toBe('fcm.googleapis.com');
    return request({
      ...options, hostname: '127.0.0.1', port: (receiver.address() as AddressInfo).port,
      agent: false, rejectUnauthorized: false,
    }, callback);
  }) as typeof https.request);
});
afterAll(() => {
  vi.restoreAllMocks();
  receiver?.close();
  server?.close();
  if (certificateDirectory) fs.rmSync(certificateDirectory, { recursive: true, force: true });
});

/** A subscription with real P-256 keys, as a browser would create it. */
function browserKeys() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return { p256dh: ecdh.getPublicKey().toString('base64url'), auth: crypto.randomBytes(16).toString('base64url') };
}

describe('notification delivery', () => {
  it('pushes new notifications to the colleague’s devices, following their preferences', async () => {
    await deliverPending(server.db, server.config); // first run only sets the starting point
    server.db.savePushSubscription('usr-6', { endpoint, ...browserKeys() }, 'test');

    writeNotification(server.db, { userId: 'usr-6', title: 'تكليف بتغطية', message: 'مؤتمر', linkUrl: '/diary/d1', category: 'diary' });
    writeNotification(server.db, { userId: 'usr-6', title: 'تنبيه عام', message: 'x', category: 'system' }); // push off by default
    const stats = await deliverPending(server.db, server.config);
    expect(stats.push).toBe(1);
    expect(received).toHaveLength(1);
    expect(received[0].headers['content-encoding']).toBe('aes128gcm');
    expect(String(received[0].headers.authorization)).toMatch(/^vapid t=/);
    expect(received[0].body.length).toBeGreaterThan(50);

    // Nothing is sent twice.
    expect((await deliverPending(server.db, server.config)).push).toBe(0);
  });

  it('never delivers in-app-only escalations externally even when the supervisor enables that category', async () => {
    const push = vi.spyOn(webpush, 'sendNotification');
    const current = server.db.getRow('notificationPrefs', 'usr-6');
    try {
      server.db.writeRow('notificationPrefs', 'usr-6', {
        id: 'usr-6', userId: 'usr-6', channels: { system: { email: true, push: true } }, watchWords: [], flashAlerts: false,
      }, 0, null);
      const id = writeNotification(server.db, { userId: 'usr-6', title: 'ESCALATION-IN-APP', message: '', category: 'system', inAppOnly: true });
      expect(await deliverPending(server.db, server.config)).toEqual({ push: 0, email: 0, skipped: 1 });
      expect(push).not.toHaveBeenCalled();
      expect(server.db.getRow('notifications', id)?.d).toMatchObject({ isRead: false, inAppOnly: true });
    } finally {
      if (current) server.db.writeRow('notificationPrefs', current.id, current.d, current.p, null);
      else server.db.deleteRow('notificationPrefs', 'usr-6', null);
      push.mockRestore();
    }
  });

  it('groups ordinary messages by exact authorized conversation and recipient without changing bell rows', async () => {
    const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
    server.db.savePushSubscription('usr-1', { endpoint: 'https://fcm.googleapis.com/push/other', ...browserKeys() }, 'test');
    const group = { id: 'delivery-test', name: 'Private group name', memberIds: ['usr-1', 'usr-6'] };
    server.db.writeRow('conversations', group.id, group, 0, null);
    try {
      const add = (userId: string, linkUrl: string, urgent = false) => writeNotification(server.db, {
        userId, senderId: userId === 'usr-1' ? 'usr-6' : 'usr-1', title: 'Private group name',
        message: 'Private message', linkUrl, urgent, category: 'message',
      });
      const path = '/messages/grp%3Adelivery-test';
      const target = path + '/entry/known-group-message';
      server.db.writeRow('messages', 'known-group-message', {
        id: 'known-group-message', channel: 'grp:delivery-test', userId: 'usr-1', to: ['usr-1', 'usr-6'], text: 'Private message',
      }, 0, 'usr-1');
      const first = add('usr-6', path);
      expect((await deliverPending(server.db, server.config)).push).toBe(1);
      const ids = [first, add('usr-6', target), add('usr-1', path),
        add('usr-6', '/messages/dm%3Ausr-1%3Ausr-6'), add('usr-6', path, true),
        add('usr-6', path + '/entry/item'), add('usr-6', '/messages/dm%3Ausr-1%3Ausr-2')];
      expect(await deliverPending(server.db, server.config)).toMatchObject({ push: ids.length - 3, skipped: 2 });
      const payloads = push.mock.calls.map(call => JSON.parse(call[1] as string));
      expect(payloads[0]).toMatchObject({ grouped: true, url: '/?open=' + encodeURIComponent(path) });
      expect(payloads[0].tag).toBe(payloads[1].tag);
      expect(payloads[1].url).toBe('/?open=' + encodeURIComponent(target));
      expect(payloads[2].tag).not.toBe(payloads[0].tag);
      expect(payloads[3].tag).not.toBe(payloads[0].tag);
      expect(payloads[3].grouped).toBe(true);
      expect(JSON.stringify(payloads[0])).not.toMatch(/Private/);
      expect(payloads[4]).toMatchObject({ tag: ids[4], urgent: true });
      expect(payloads).toHaveLength(5);
      for (const id of ids) expect(server.db.getRow('notifications', id)?.d).toMatchObject({ isRead: false, message: 'Private message' });
    } finally {
      push.mockRestore();
      server.db.deletePushSubscription('https://fcm.googleapis.com/push/other', 'usr-1');
    }
  });

  it('groups only authorized ordinary task notices for exactly the same task', async () => {
    const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
    try {
      for (const [id, priority] of [['push-task-one', 'MEDIUM'], ['push-task-two', 'LOW'], ['push-task-high', 'HIGH']]) {
        server.db.writeRow('tasks', id, { id, assigneeId: 'usr-1', creatorId: 'usr-1', priority }, 0, null);
      }
      server.db.savePushSubscription('usr-1', { endpoint: 'https://fcm.googleapis.com/push/other', ...browserKeys() }, 'test');
      const add = (id: string, urgent = false) => writeNotification(server.db, {
        userId: 'usr-1', senderId: 'usr-6', title: 'Private task title', message: 'Private task update',
        linkUrl: '/tasks/' + id, urgent, category: 'assignment',
      });
      const ids = [add('push-task-one'), add('push-task-one'), add('push-task-two'),
        add('push-task-high'), add('push-task-one', true), add('push-task-one?queue=review'), add('missing-task')];
      expect(await deliverPending(server.db, server.config)).toMatchObject({ push: ids.length - 1, skipped: 1 });
      const payloads = push.mock.calls.map(call => JSON.parse(call[1] as string));
      expect(payloads[0]).toMatchObject({ grouped: true, url: '/?open=%2Ftasks%2Fpush-task-one' });
      expect(payloads[0].tag).toBe(payloads[1].tag);
      expect(payloads[2].tag).not.toBe(payloads[0].tag);
      expect(payloads[2].grouped).toBe(true);
      for (let i = 3; i < payloads.length; i++) expect(payloads[i].tag).toBe(ids[i]);
      expect(JSON.stringify(payloads[0])).not.toMatch(/Private/);
    } finally {
      push.mockRestore();
      server.db.deletePushSubscription('https://fcm.googleapis.com/push/other', 'usr-1');
    }
  });

  it('targets just the exact subscription of the signed-in user and leaves the other devices alone', async () => {
    const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
    const A = 'https://fcm.googleapis.com/push/current-device';
    const B = 'https://fcm.googleapis.com/push/other-device';
    const C = 'https://fcm.googleapis.com/push/foreign-device';
    try {
      const reporter = await loginAgent(server.app, 'reporter@akhbar.tv');
      const test = (endpoint: string) => reporter.post('/api/v1/notifications/test-device').set('X-NRCS-Client', 'web').send({ endpoint });
      server.db.savePushSubscription('usr-6', { endpoint: A, ...browserKeys() }, 'test');
      server.db.savePushSubscription('usr-6', { endpoint: B, ...browserKeys() }, 'test');
      server.db.savePushSubscription('usr-1', { endpoint: C, ...browserKeys() }, 'test');
      const result = await test(A);
      expect(result.status).toBe(200);
      expect(result.body).toEqual({ ok: true, accepted: true });
      expect(push.mock.calls).toHaveLength(1);
      expect(push.mock.calls[0][0].endpoint).toBe(A);
      expect(push.mock.calls[0][2]?.TTL).toBeGreaterThan(0);
      expect(push.mock.calls[0][2]?.TTL).toBeLessThanOrEqual(60);
      expect((await test(C)).status).toBe(404);
      expect((await test(A + '/')).status).toBe(404);

      // Account re-registration while the provider request is in flight must not remove the new row.
      push.mockImplementationOnce(async () => {
        server.db.savePushSubscription('usr-1', { endpoint: A, ...browserKeys() }, 'test');
        throw Object.assign(new Error('expired'), { statusCode: 410 });
      });
      expect((await test(A)).body).toEqual({ ok: true, accepted: false });
      expect(server.db.listPushSubscriptions('usr-1').some(sub => sub.endpoint === A)).toBe(true);
      expect((await test(A)).status).toBe(404);
      expect(push.mock.calls).toHaveLength(2);
    } finally {
      for (const endpoint of [A, B, C]) server.db.deletePushSubscription(endpoint);
      push.mockRestore();
    }
  });

  it('blocks queued resource alerts after reassignment or group removal and caps remaining provider TTL', async () => {
    const push = vi.spyOn(webpush, 'sendNotification').mockResolvedValue({ statusCode: 201, headers: {}, body: '' });
    try {
      server.db.writeRow('tasks', 'reassigned', { id: 'reassigned', assigneeId: 'usr-1', creatorId: 'usr-1', priority: 'LOW' }, 0, null);
      server.db.writeRow('conversations', 'removed', { id: 'removed', name: 'Removed', memberIds: ['usr-1'] }, 0, null);
      for (const [linkUrl, category] of [['/tasks/reassigned', 'assignment'], ['/messages/grp%3Aremoved', 'message']] as const) {
        writeNotification(server.db, { userId: 'usr-6', senderId: 'usr-1', category, linkUrl, title: 'Secret', message: 'Secret' });
      }
      writeNotification(server.db, { userId: 'usr-6', category: 'diary', title: 'Ordinary', message: 'x' }, {
        id: 'push-nearly-expired', createdAt: new Date(Date.now() - 3_570_000).toISOString(),
      });
      writeNotification(server.db, { userId: 'usr-6', category: 'diary', title: 'Expired', message: 'x' }, {
        id: 'push-expired', createdAt: new Date(Date.now() - 3_700_000).toISOString(),
      });
      expect(await deliverPending(server.db, server.config)).toMatchObject({ push: 1, skipped: 3 });
      expect(push.mock.calls).toHaveLength(1);
      expect(push.mock.calls[0][2]?.TTL).toBeGreaterThan(0);
      expect(push.mock.calls[0][2]?.TTL).toBeLessThanOrEqual(30);
      expect(JSON.parse(String(push.mock.calls[0][1]))).toMatchObject({ eventId: 'push-nearly-expired' });
    } finally {
      push.mockRestore();
    }
  });

  it('respects quiet hours except for urgent items, and drops dead subscriptions', async () => {
    // A 00:00–23:59 window excludes exactly 23:59 on the station clock.
    // Keep fixture time within one minute of wall time (later delivery tests
    // share the cursor and notification TTLs), and pin the eligible minute.
    const wallNow = Date.now();
    const quietNow = wallNow - (stationMinutes(server.db, wallNow) === 1439 ? 60_000 : 0);
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(quietNow);
    try {
      expect(stationMinutes(server.db)).toBeLessThan(1439);
      received = [];
      server.db.writeRow('notificationPrefs', 'usr-6', { id: 'usr-6', userId: 'usr-6', channels: {}, watchWords: [], flashAlerts: true, quietFrom: '00:00', quietTo: '23:59' }, 0, null);
      writeNotification(server.db, { userId: 'usr-6', title: 'عادي', message: '', category: 'diary' });
      writeNotification(server.db, { userId: 'usr-6', title: 'عاجل', message: '', category: 'wire', urgent: true });
      const stats = await deliverPending(server.db, server.config);
      expect(stats.push).toBe(1);

      status = 410;
      writeNotification(server.db, { userId: 'usr-6', title: 'عاجل 2', message: '', category: 'wire', urgent: true, senderId: 'usr-1' });
      await deliverPending(server.db, server.config);
      expect(server.db.listPushSubscriptions('usr-6')).toHaveLength(0);
      expect(server.db.listCollection('notifications').some(row => row.d.userId === 'usr-1' && row.d.title === 'تعذّر توصيل أحد تنبيهاتك')).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it('skips queued assignment notifications while the module is disabled', async () => {
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.savePushSubscription('usr-6', { endpoint, ...browserKeys() }, 'test');
    writeNotification(server.db, { userId: 'usr-6', title: 'تكليف', message: '', linkUrl: '/cards/example', category: 'assignment', urgent: true });
    server.db.writeRow('settings', settings.id, { ...settings.d, moduleAccess: { assignments: { mode: 'disabled' } } }, settings.p, null);
    try {
      expect(await deliverPending(server.db, server.config)).toEqual({ push: 0, email: 0, skipped: 1 });
    } finally {
      server.db.writeRow('settings', settings.id, settings.d, settings.p, null);
    }
  });

  it('builds a safe Arabic e-mail with a deep link', () => {
    const mail = notificationEmail({ title: '<b>عنوان</b>', message: 'نص', category: 'diary', linkUrl: '/diary/d1' }, server.config);
    expect(mail.subject).toContain('عنوان');
    expect(mail.html).toContain('&lt;b&gt;');
    expect(mail.html).toContain('dir="rtl"');
    expect(mail.html).toContain(openUrl(server.config, '/diary/d1').replace(/&/g, '&amp;'));
    expect(openUrl(server.config, '/diary/d1')).toBe('https://madar.example.com/?open=%2Fdiary%2Fd1');
  });
});
