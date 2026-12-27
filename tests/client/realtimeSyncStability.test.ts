import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataStore, type Transport } from '../../src/services/dataStore';

class Stream extends EventTarget {
  static active: Stream[];
  close = vi.fn();
  onopen?: () => void;
  onerror?: () => void;
  constructor() {
    super();
    Stream.active.push(this);
  }
  revision(n: number) {
    this.dispatchEvent(new MessageEvent('rev', {data: String(n)}));
  }
}

let store: DataStore;
beforeEach(() => {
  vi.useFakeTimers();
  Stream.active = [];
  vi.stubGlobal('EventSource', Stream);
  vi.stubGlobal('localStorage', { getItem: () => null, setItem: () => {}, removeItem: () => {} });
});
afterEach(() => {
  store?.stop();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

function setup() {
  let online = true;
  let changed: (online: boolean) => void;
  const boot = deferred<{rev: number; dbId: string; collections: object}>();
  const changes = deferred<{rev: number; dbId: string; reset: boolean}>();
  const urls: string[] = [];
  const transport = async (url: string) => {
    if (url === '/api/v1/data') return boot.promise;
    if (!url.startsWith('/api/v1/data/changes?')) throw new Error(url);
    urls.push(url);
    return urls.length === 1 ? changes.promise : {rev: 4, dbId: 'desk', reset: false};
  };
  store = new DataStore(transport as Transport, true, {
    connectivity: {
      isOnline: () => online,
      subscribe(listener) { changed = listener; return () => {}; },
    },
  });
  const start = store.start('editor');
  return {
    urls, changes,
    connect(value: boolean) { online = value; changed(value); },
    async ready() { boot.resolve({ rev: 1, dbId: 'desk', collections: {} }); await start; },
    async finish(rev: number) {
      changes.resolve({rev, dbId: 'desk', reset: false});
      await vi.advanceTimersByTimeAsync(0);
    },
  };
}

it('leaves a timed-out foreground command unconfirmed without replay on a legacy phone', async () => {
  vi.stubGlobal('AbortSignal', {});
  const delayed = deferred<unknown>();
  const attempts: AbortSignal[] = [];
  const transport: Transport = async <T>(url: string, init?: RequestInit) => {
    if (url === '/api/v1/data') return { rev: 1, dbId: 'desk', collections: {} } as T;
    if (url !== '/api/v1/data/sync') throw new Error(url);
    attempts.push(init!.signal!);
    return delayed.promise as Promise<T>;
  };
  store = new DataStore(transport, false);
  await store.start('director');
  const scope = store.foregroundScope('director')!;
  const reply = store.sendAirDecision('director', scope, null, {
    action: 'start', showId: 'show-test', segmentId: 'segment-test',
  }).catch(error => error);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(attempts).toHaveLength(1);
  expect(attempts[0].aborted).toBe(true);
  expect((await reply).message).toContain('لم يصل تأكيد الخادم');
  delayed.resolve({ dbId: 'desk', results: [{ ok: true, row: {
    c: 'onAir', id: 'show-test', v: 1, d: { episodeId: 'show-test', status: 'LIVE',
      currentSegmentId: 'segment-test', operatorId: 'director' },
  } }] });
  await store.flush({ force: true });
  expect(attempts).toHaveLength(1);
  expect(store.syncState().pending).toBe(0);
  expect(store.get('nrcs_onair_v1', [])).toEqual([]);
});

it('opens just one stream when visibility and online events fire during a slow login', async () => {
  const f = setup();
  f.connect(true);
  f.connect(true);
  await f.ready();
  expect(Stream.active).toHaveLength(1);
  store.stop();
  expect(Stream.active[0].close).toHaveBeenCalledOnce();
});

it('ignores callbacks from a replaced stream without dropping a current revocation', async () => {
  const f = setup();
  await f.ready();
  const old = Stream.active[0];
  f.connect(false);
  f.connect(true);
  const current = Stream.active[1];
  await f.finish(2);
  old.dispatchEvent(new Event('session-ended'));
  old.revision(3);
  old.onerror?.();
  old.onopen?.();
  expect(current.close).not.toHaveBeenCalled();
  expect(f.urls).toHaveLength(1);
  current.dispatchEvent(new Event('session-ended'));
  expect(current.close).toHaveBeenCalledOnce();
  expect(f.urls).toHaveLength(2);
});

it('uses the active response for a burst already covered by its revision and keeps the fallback poll', async () => {
  const f = setup();
  await f.ready();
  const stream = Stream.active[0];
  stream.onopen?.();
  for (let i = 0; i < 50; i++) stream.revision(2 + (i % 3));
  await f.finish(4);
  expect(f.urls).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(30_000);
  expect(f.urls).toHaveLength(2);
});

it('fetches a revision newer than the active response exactly once', async () => {
  const f = setup();
  await f.ready();
  const stream = Stream.active[0];
  stream.revision(2);
  stream.revision(4);
  stream.revision(3);
  await f.finish(3);
  expect(f.urls).toEqual(['/api/v1/data/changes?since=1', '/api/v1/data/changes?since=3']);
});

it('preserves explicit rechecks even if an in-flight read covers the stream event', async () => {
  const f = setup();
  await f.ready();
  const stream = Stream.active[0];
  stream.onopen?.();
  stream.revision(3);
  stream.dispatchEvent(new Event('session-ended'));
  await f.finish(3);
  expect(f.urls).toHaveLength(2);
});

it('rechecks after an interrupted read when a revision was announced in flight', async () => {
  const f = setup();
  await f.ready();
  Stream.active[0].onopen?.();
  Stream.active[0].revision(2);
  f.changes.reject(new Error('lost connection'));
  await vi.advanceTimersByTimeAsync(0);
  expect(f.urls).toHaveLength(2);
});
