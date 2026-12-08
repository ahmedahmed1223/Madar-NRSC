import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('delivers a push payload as an Arabic notification and waits for the browser', async () => {
  const callbacks = new Map<string, (event: unknown) => void>();
  const showNotification = vi.fn(async () => undefined);
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: {
      addEventListener: (name: string, listener: (event: unknown) => void) => callbacks.set(name, listener),
      registration: { showNotification },
    },
  });

  const payload = { title: 'تكليف عاجل', body: 'وصل تكليف جديد', tag: 'task-1', url: '/tasks', urgent: true };
  const waitUntil = vi.fn();
  const onPush = callbacks.get('push');
  expect(onPush).toBeDefined();
  onPush?.({ data: { json: () => payload }, waitUntil });
  expect(showNotification).toHaveBeenCalledWith(payload.title, expect.objectContaining({
    body: payload.body,
    tag: payload.tag,
    renotify: true,
    requireInteraction: true,
    lang: 'ar',
    dir: 'rtl',
    data: { url: '/tasks' },
  }));
  expect(waitUntil).toHaveBeenCalledOnce();
  await waitUntil.mock.calls[0][0];
});

it('updates only the tagged group without ringing again, and opens its exact conversation', async () => {
  const callbacks = new Map<string, (event: unknown) => void>();
  const tray = new Map<string, { data: { url: string } }>();
  const showNotification = vi.fn(async (_title, options) => { tray.set(options.tag, options); });
  const openWindow = vi.fn(async () => undefined);
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    URL,
    self: {
      addEventListener: (name: string, listener: (event: unknown) => void) => callbacks.set(name, listener),
      location: { origin: 'https://madar.example.com' },
      registration: { showNotification },
      clients: { matchAll: async () => [], openWindow },
    },
  });
  const path = '/?open=' + encodeURIComponent('/messages/grp%3Ateam');
  const send = async (payload: unknown) => {
    const promises: Promise<unknown>[] = [];
    callbacks.get('push')?.({ data: { json: () => payload }, waitUntil: (p: Promise<unknown>) => promises.push(p) });
    await Promise.all(promises);
  };
  const group = { tag: 'madar-group-example', grouped: true, title: 'رسالة في مدار', url: path };
  await send(group);
  await send(group);
  await send({ tag: 'urgent-extra', urgent: true, title: 'تنبيه عاجل', url: path });
  expect(tray.size).toBe(2);
  expect(showNotification.mock.calls.slice(0, 2).map(([, options]) => options.renotify)).toEqual([false, false]);
  expect(showNotification.mock.calls[2][1]).toMatchObject({ requireInteraction: true, renotify: true });

  const close = vi.fn();
  const promises: Promise<unknown>[] = [];
  callbacks.get('notificationclick')?.({
    notification: { ...tray.get(group.tag), close },
    waitUntil: (p: Promise<unknown>) => promises.push(p),
  });
  await Promise.all(promises);
  expect(close).toHaveBeenCalledOnce();
  expect(openWindow).toHaveBeenCalledWith('https://madar.example.com' + path);
});


it('ignores expired delivery and simultaneous replay of one visible urgent alert', async () => {
  const callbacks = new Map<string, (event: unknown) => void>();
  const tray = new Map<string, { data: { eventId: string } }>();
  const showNotification = vi.fn(async (_title, options) => { tray.set(options.tag, options); });
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: {
      addEventListener: (name: string, listener: (event: unknown) => void) => callbacks.set(name, listener),
      registration: {
        showNotification,
        getNotifications: async ({ tag }: { tag: string }) => tray.has(tag) ? [tray.get(tag)] : [],
      },
    },
  });
  const promises: Promise<unknown>[] = [];
  const send = (data: unknown) => callbacks.get('push')?.({
    data: { json: () => data }, waitUntil: (p: Promise<unknown>) => promises.push(p),
  });
  send({ title: 'Expired', expiresAt: Date.now() - 1000 });
  const fresh = { tag: 'urgent-1', eventId: 'urgent-1', urgent: true, title: 'Urgent', expiresAt: Date.now() + 60_000 };
  send(fresh);
  send(fresh);
  await Promise.all(promises);
  expect(showNotification).toHaveBeenCalledOnce();
  expect(showNotification).toHaveBeenCalledWith('Urgent', expect.objectContaining({ requireInteraction: true }));
});
