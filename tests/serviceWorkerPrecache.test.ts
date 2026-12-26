import { createHash, webcrypto } from 'node:crypto';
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


const buildVersion = (assets: string[]) => createHash('sha256').update([...assets].sort().join('\n')).digest('hex').slice(0, 24);
const buildCacheName = (assets: string[]) => `madar-app-${buildVersion(assets)}`;
const appControl = 'madar-control-app';

function reuseHarness(assets: string[]) {
  const version = buildVersion(assets);
  const entries = new Map<string, Map<string, Response>>();
  const messages: Array<(event: unknown) => void> = [];
  const lookups: [string, string][] = [];
  const body = (path: string) => `network:${path}`;
  const fetch = vi.fn(async (request: string) => request === '/app-assets.json'
    ? Response.json({ version, assets })
    : new Response(body(request)));
  const key = (request: Request | string) => new URL(typeof request === 'string' ? request : request.url, 'https://madar.example').pathname;
  const open = (name: string) => {
    const cache = entries.get(name) ?? new Map<string, Response>();
    entries.set(name, cache);
    return cache;
  };
  const caches = {
    keys: async () => [...entries.keys()],
    delete: async (name: string) => entries.delete(name),
    open: async (name: string) => {
      const cache = open(name);
      return {
        match: async (request: Request | string) => { lookups.push([name, key(request)]); return cache.get(key(request))?.clone(); },
        put: async (request: Request | string, response: Response) => { cache.set(key(request), response.clone()); },
        keys: async () => [...cache.keys()].map(path => new Request(`https://madar.example${path}`)),
        delete: async (request: Request | string) => cache.delete(key(request)),
      };
    },
  };
  runInNewContext(readFileSync(new URL('../public/sw.js', import.meta.url), 'utf8'), {
    self: { location: { origin: 'https://madar.example' }, addEventListener: (name: string, fn: (event: unknown) => void) => { if (name === 'message') messages.push(fn); } },
    caches, fetch, Response, URL, Set, crypto: webcrypto, TextEncoder,
  });
  const seed = (paths: string[], label: string, options: { omit?: string, marker?: string | null } = {}) => {
    const name = buildCacheName(paths), cache = open(name);
    for (const path of [...paths, '/index.html', '/theme-init.js']) if (path !== options.omit) cache.set(path, new Response(`${label}:${path}`));
    if (options.marker !== null) cache.set('/app-complete', new Response(options.marker ?? buildVersion(paths)));
    return name;
  };
  const setPointer = (key: string, name: string) => open(appControl).set(key, new Response(name));
  const precache = async () => {
    let work: Promise<void> | undefined;
    for (const fn of messages) fn({ data: { type: 'precache-app' }, waitUntil: (promise: Promise<void>) => { work = promise; } });
    await work;
  };
  return { version, entries, open, body, fetch, seed, setPointer, precache, lookups, target: buildCacheName(assets) };
}

it.each(['/assets/TasksView-abcdef12.js', '/index.html', '/theme-init.js'])('repairs an evicted %s in the active build without replacing healthy files', async missing => {
  const assets = ['/assets/TasksView-abcdef12.js', '/assets/Other-abcdef12.js'];
  const h = reuseHarness(assets);
  const active = h.seed(assets, 'active', { omit: missing });
  const previous = h.seed(['/assets/Older-abcdef12.js'], 'previous');
  h.setPointer('/active-app', active);
  h.setPointer('/previous-app', previous);
  await h.precache();
  expect(await h.open(active).get(missing)?.clone().text()).toBe(h.body(missing));
  expect(h.fetch.mock.calls.map(([url]) => url)).toEqual(['/app-assets.json', missing]);
  expect(await h.open(appControl).get('/previous-app')?.clone().text()).toBe(previous);
  await h.precache();
  expect(h.fetch.mock.calls.at(-1)?.[0]).toBe('/app-assets.json');
  expect(h.fetch).toHaveBeenCalledTimes(3);
});

it('reuses only shared hashed files from complete pointed-to builds, while fetching fresh mutable files and shell', async () => {
  const fromActive = '/assets/App-Abc12345.js';
  const fromPrevious = '/assets/font-B_CdE123.woff2';
  const local = '/assets/Already-1234abcd.js';
  const fromRuntime = '/assets/Boot-Zc89abcd.css';
  const mutable = '/assets/config.js';
  const fresh = '/assets/New-abcdef12.js';
  const unreferenced = '/assets/Unknown-abcdef12.js';
  const activeOnly = '/assets/Old-1122abcd.js';
  const assets = [fromActive, fromPrevious, local, fromRuntime, mutable, fresh, unreferenced];
  const h = reuseHarness(assets);
  const active = h.seed([fromActive, mutable, activeOnly], 'active');
  const previous = h.seed([fromPrevious], 'previous');
  const ignored = h.seed([unreferenced], 'unreferenced');
  h.setPointer('/active-app', active);
  h.setPointer('/previous-app', previous);
  h.open(h.target).set(local, new Response(`target:${local}`));
  h.open('madar-app-runtime').set(fromRuntime, new Response(`runtime:${fromRuntime}`));
  await h.precache();

  const target = h.open(h.target);
  const expected = [
    [fromActive, `active:${fromActive}`], [fromPrevious, `previous:${fromPrevious}`],
    [local, `target:${local}`], [fromRuntime, `runtime:${fromRuntime}`],
    ...[mutable, fresh, unreferenced, '/index.html', '/theme-init.js'].map(path => [path, h.body(path)]),
  ];
  for (const [path, value] of expected) expect(await target.get(path)?.text(), path).toEqual(value);
  expect([...target.keys()].sort()).toEqual([...assets, '/index.html', '/theme-init.js', '/app-complete'].sort());
  expect(await target.get('/app-complete')?.text()).toBe(h.version);
  expect(await h.open(appControl).get('/active-app')?.text()).toBe(h.target);
  expect(await h.open(appControl).get('/previous-app')?.text()).toBe(active);
  expect(h.entries.has(active)).toBe(true);
  expect(h.entries.has(previous)).toBe(false);
  expect(h.entries.has(ignored)).toBe(false);
  expect(h.fetch.mock.calls.map(([path]) => path).sort()).toEqual(['/app-assets.json', mutable, fresh, unreferenced, '/index.html', '/theme-init.js'].sort());
  // The verified manifest membership is already known, so cache misses must not
  // add one asynchronous CacheStorage probe per donor for every changed chunk.
  expect(h.lookups.filter(([name, path]) => [active, previous].includes(name) && path.startsWith('/assets/')).sort()).toEqual([[active, fromActive], [previous, fromPrevious]].sort());
});

it.each(['missing-marker', 'incorrect-marker', 'missing-asset', 'missing-shell', 'missing-theme', 'unverified-name'] as const)('does not borrow assets from an unverified donor (%s)', async (reason) => {
  const shared = '/assets/Shared-Abc12345.js';
  const oldOnly = '/assets/Old-Sub12345.css';
  const fresh = '/assets/Fresh-xyz12345.js';
  const h = reuseHarness([shared, fresh]);
  const name = h.seed([shared, oldOnly], 'old', {
    ...(reason === 'missing-marker' ? { marker: null } : {}),
    ...(reason === 'incorrect-marker' ? { marker: 'not-the-build-version' } : {}),
    ...(reason === 'missing-asset' ? { omit: oldOnly } : {}),
    ...(reason === 'missing-shell' ? { omit: '/index.html' } : {}),
    ...(reason === 'missing-theme' ? { omit: '/theme-init.js' } : {}),
  });
  if (reason === 'unverified-name') {
    // Even a cache with a marker and full keyset must match its name.
    const wrong = `madar-app-${'0'.repeat(24)}`;
    h.entries.set(wrong, h.open(name));
    h.setPointer('/active-app', wrong);
  } else h.setPointer('/active-app', name);
  await h.precache();
  expect(await h.open(h.target).get(shared)?.text()).toBe(h.body(shared));
  expect(h.fetch).toHaveBeenCalledWith(shared, expect.objectContaining({ priority: 'low' }));
  expect(await h.open(appControl).get('/active-app')?.text()).toBe(h.target);
});


it('downloads fresh content when a matched cached response is unusable or a runtime filename is mutable', async () => {
  const shared = '/assets/Shared-1234abcd.js';
  const mutable = '/assets/config.js';
  const h = reuseHarness([shared, mutable]);
  const active = h.seed([shared], 'old');
  // A complete keyset does not make an unusable response safe to copy.
  h.open(active).set(shared, new Response('unavailable', { status: 503 }));
  h.setPointer('/active-app', active);
  h.open('madar-app-runtime').set(mutable, new Response('old mutable content'));
  await h.precache();
  expect(await h.open(h.target).get(shared)?.text()).toBe(h.body(shared));
  expect(await h.open(h.target).get(mutable)?.text()).toBe(h.body(mutable));
  expect(await h.open(appControl).get('/active-app')?.text()).toBe(h.target);
});
