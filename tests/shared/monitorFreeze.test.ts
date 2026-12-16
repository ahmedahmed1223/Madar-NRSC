import { expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

it('warns once after 15s, reports recovery duration and ignores manual pause', () => {
  const events: Record<string, (event?: unknown) => void> = {};
  const messages: { value?: string; outage?: number }[] = [];
  const parent = { postMessage: (message: typeof messages[number]) => messages.push(message) };
  const target = { addEventListener: (key: string, fn: () => void) => { events[key] = fn; } };
  const video = { ...target, play: async () => {}, load() {}, removeAttribute() {}, currentTime: 0, paused: false };
  let now = 0;
  runInNewContext(readFileSync('public/monitor-player.js', 'utf8'), { window: target, document: { querySelector: () => video },
    location: { origin: 'local' }, parent, Date: { now: () => now }, setInterval: (fn: () => void) => { events.tick = fn; }, setTimeout() {}, clearTimeout() {} });
  events.message({ source: parent, origin: 'local', data: { kind: 'monitor-command', playing: true, format: 'video', url: 'https://example.invalid/demo' } });
  events.playing();
  now = 15000; events.tick(); events.tick();
  expect(messages.filter(m => m.value === 'frozen')).toHaveLength(1);
  now += 1000; video.currentTime++; events.tick();
  expect(messages.at(-1)).toMatchObject({ value: 'playing', outage: 16 });
  video.paused = true; events.pause(); now += 20000; events.tick();
  expect(messages.at(-1)?.value).toBe('paused');
});
