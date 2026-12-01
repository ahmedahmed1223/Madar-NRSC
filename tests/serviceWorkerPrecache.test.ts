import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

it('serves a downloaded screen asset while preparing the rest of the release at low priority', async () => {
  const version = 'a'.repeat(24);
  const assets = ['/assets/TasksView-1234.js', '/assets/ReportsView-5678.js'];
  const cachesByName = new Map<string, Map<string, Response>>();
  const listeners = new Map<string, Array<(event: unknown) => void>>();
  const listen = (name: string, listener: (event: unknown) => void) => {
    listeners.set(name, [...(listeners.get(name) ?? []), listener]);
  };
  const dispatch = (name: string, event: unknown) => {
    for (const listener of listeners.get(name) ?? []) listener(event);
  };
  let finishDownload!: () => void;
  const waitingForReport = new Promise<void>(resolve => { finishDownload = resolve; });
  const fetch = vi.fn(async (request: Request | string) => {
    if (request === '/app-assets.json') return Response.json({ version, assets });
    if (request === assets[1]) await waitingForReport;
    if (typeof request !== 'string') return new Response('foreground duplicate', { status: 503 });
    return new Response(request);
  });
  const cacheKey = (request: Request | string) => new URL(typeof request === 'string' ? request : request.url, 'https://madar.example').pathname;
  const caches = {
    keys: async () => Array.from(cachesByName.keys()),
    delete: async (name: string) => cachesByName.delete(name),
    open: async (name: string) => {
      const entries = cachesByName.get(name) ?? new Map<string, Response>();
      cachesByName.set(name, entries);
      return {
        match: async (request: Request | string) => entries.get(cacheKey(request))?.clone(),
        put: async (request: Request | string, value: Response) => { entries.set(cacheKey(request), value); },
        keys: async () => Array.from(entries.keys(), entry => new Request(`https://madar.example${entry}`)),
        delete: async (request: Request | string) => entries.delete(cacheKey(request)),
      };
    },
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: { location: { origin: 'https://madar.example' }, addEventListener: listen },
    caches, fetch, Response, URL, Set,
  });

  let precaching: Promise<void> | undefined;
  dispatch('message', { data: { type: 'precache-app' }, waitUntil: (work: Promise<void>) => { precaching = work; } });
  try {
    await expect.poll(() => cachesByName.get(`madar-app-${version}`)?.has(assets[0])).toBe(true);
    expect(cachesByName.get('madar-control-app')?.has('/active-app')).toBe(false);

    let foreground: Promise<Response> | undefined;
    dispatch('fetch', { request: new Request(`https://madar.example${assets[0]}`), respondWith: (response: Promise<Response>) => { foreground = response; } });
    expect(await (await foreground)?.text()).toBe(assets[0]);
    expect(fetch).toHaveBeenCalledWith(assets[0], expect.objectContaining({ priority: 'low' }));
  } finally {
    finishDownload();
    await precaching;
  }
  expect(await cachesByName.get('madar-control-app')?.get('/active-app')?.text()).toBe(`madar-app-${version}`);
});
