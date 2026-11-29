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
  expect(waitUntil).toHaveBeenCalledWith(showNotification.mock.results[0].value);
  await showNotification.mock.results[0].value;
});
