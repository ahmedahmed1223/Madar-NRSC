import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Connectivity, DataStore, DataStoreEvent, OFFLINE_PROBE_MS, RETRY_MAX_MS, Transport } from '../../src/services/dataStore';
import { COLLECTIONS, SyncOp } from '../../src/shared/collections';

/**
 * Field reporters lose the network mid-edit. One save must not turn into hundreds of requests a
 * second: retries are spaced out (1s, 2s, 4s … 60s), pause while the browser is offline, there is
 * never more than one request in flight, and the queue is sent in order once the network is back.
 */

const GUESTS = COLLECTIONS.guests.storageKey;

it('loads paged workspace history and merges server-filtered search results', async () => {
  const initial = { c: 'guests' as const, id: 'gst-current', v: 1, p: 0, d: { id: 'gst-current', fullName: 'ضيف حديث' } };
  const older = { c: 'guests' as const, id: 'gst-older', v: 1, p: 1, d: { id: 'gst-older', fullName: 'ضيف أقدم' } };
  const historicalMatch = { c: 'guests' as const, id: 'gst-search', v: 1, p: 2, d: { id: 'gst-search', fullName: 'ضيف بحث تاريخي' } };
  const nextHistoricalMatch = { c: 'guests' as const, id: 'gst-search-next', v: 1, p: 3, d: { id: 'gst-search-next', fullName: 'ضيف بحث تاريخي آخر' } };
  const transport = (async (url: string) => {
    if (url === '/api/v1/data') {
      return { rev: 1, collections: { guests: [initial] }, windows: { guests: { cursor: '1~gst-current', hasMore: true } } };
    }
    if (url.includes('/collections/guests') && url.includes('query=') && url.includes('cursor=')) {
      return { rows: [nextHistoricalMatch], cursor: '3~gst-search-next', hasMore: false };
    }
    if (url.includes('/collections/guests') && url.includes('query=')) {
      return { rows: [historicalMatch], cursor: '2~gst-search', hasMore: true };
    }
    if (url.includes('/collections/guests')) {
      return { rows: [older], cursor: '2~gst-older', hasMore: false };
    }
    throw new Error(`unexpected ${url}`);
  }) as Transport;
  const store = new DataStore(transport, false);
  try {
    await store.start('editor');
    expect(store.collectionHasMore('guests')).toBe(true);
    await expect(store.loadMoreCollection('guests')).resolves.toBe(true);
    expect(store.get<any[]>(GUESTS, []).map(guest => guest.id)).toContain('gst-older');
    expect(store.collectionHasMore('guests')).toBe(false);

    const matches = await store.searchCollection('guests', 'بحث تاريخي');
    expect(matches.map(row => row.id)).toEqual(['gst-search']);
    expect(store.collectionSearchHasMore('guests', 'بحث تاريخي')).toBe(true);
    await expect(store.loadMoreSearchCollection('guests', 'بحث تاريخي')).resolves.toBe(true);
    expect(store.collectionSearchHasMore('guests', 'بحث تاريخي')).toBe(false);
    expect(store.get<any[]>(GUESTS, []).map(guest => guest.id)).toContain('gst-search');
    expect(store.get<any[]>(GUESTS, []).map(guest => guest.id)).toContain('gst-search-next');
  } finally {
    store.stop();
  }
});

it('keeps a source screen search cursor while another query runs in the launcher', async () => {
  const screenHit = { c: 'guests' as const, id: 'guest-first', v: 1, p: 1, d: { id: 'guest-first', fullName: 'ضيف القائمة الأول' } };
  const screenNext = { c: 'guests' as const, id: 'guest-next', v: 1, p: 2, d: { id: 'guest-next', fullName: 'ضيف القائمة التالي' } };
  const launcherHit = { c: 'guests' as const, id: 'guest-launcher', v: 1, p: 3, d: { id: 'guest-launcher', fullName: 'ضيف البحث العام' } };
  let respond: ((result: unknown) => void) | undefined;
  const transport = (async (url: string) => {
    if (url === '/api/v1/data') return { rev: 1, dbId: 'catalog-db', collections: { guests: [] } };
    if (url === '/api/v1/data/launcher-catalog-search') return new Promise(resolve => { respond = resolve; });
    if (url.includes('cursor=1%7Eguest-first')) return { rows: [screenNext], cursor: null, hasMore: false };
    if (url.includes('/collections/guests')) return { rows: [screenHit], cursor: '1~guest-first', hasMore: true };
    throw new Error('Unexpected request: ' + url);
  }) as Transport;
  const store = new DataStore(transport, false);
  const controller = new AbortController();
  try {
    await store.start('editor');
    await store.searchCollection('guests', 'القائمة');
    const lookup = store.prefetchLauncherCatalog('البحث العام', controller.signal);
    respond?.({ success: true, scope: { userId: 'editor', dbId: 'catalog-db' }, query: 'البحث العام',
      sources: [{ collection: 'guests', rows: [launcherHit], hasMore: false }] });
    await lookup;
    expect(store.collectionSearchHasMore('guests', 'القائمة')).toBe(true);
    expect(store.collectionSearchHasMore('guests', 'البحث العام')).toBe(false);
    await expect(store.loadMoreSearchCollection('guests', 'القائمة')).resolves.toBe(true);
    expect(store.get<{ id: string }[]>(GUESTS, []).map(guest => guest.id))
      .toEqual(expect.arrayContaining([screenHit.id, screenNext.id, launcherHit.id]));

    const oldScope = store.prefetchLauncherCatalog('البحث العام', controller.signal);
    await store.start('other-editor');
    respond?.({ success: true, scope: { userId: 'editor', dbId: 'catalog-db' }, query: 'البحث العام',
      sources: [{ collection: 'guests', rows: [launcherHit], hasMore: false }] });
    await oldScope;
    expect(store.get<{ id: string }[]>(GUESTS, []).map(guest => guest.id)).not.toContain(launcherHit.id);
  } finally {
    store.stop();
  }
});

it('emits changed reference/context rows once and batches context media references', async () => {
  const mediaIds = Array.from({ length: 205 }, (_, index) => `med-context-${index}`);
  const parent = { c: 'bulletins' as const, id: 'bul-context', v: 1, p: 0, d: { id: 'bul-context', title: 'نشرة سياق' } };
  const story = { c: 'bulletinStories' as const, id: 'bst-context', v: 1, p: 0, d: { id: 'bst-context', bulletinId: parent.id, mediaIds } };
  const referenceBatchSizes: number[] = [];
  const transport = (async (url: string, init: any = {}) => {
    if (url === '/api/v1/data') return { rev: 1, collections: { bulletins: [], bulletinStories: [], media: [] } };
    if (url === '/api/v1/data/context') return { success: true, parent, rows: [story] };
    if (url === '/api/v1/data/references') {
      const ids = init.json.ids as string[];
      referenceBatchSizes.push(ids.length);
      return { success: true, rows: ids.map(id => ({ c: 'media', id, v: 1, p: Number(id.split('-').at(-1)), d: { id, title: id } })) };
    }
    throw new Error(`unexpected ${url}`);
  }) as Transport;
  const store = new DataStore(transport, false);
  const events: DataStoreEvent[] = [];
  try {
    await store.start('editor');
    store.subscribe(event => events.push(event));
    await expect(store.loadCollectionContext('bulletins', parent.id)).resolves.toHaveLength(2);
    expect(store.get<any[]>(COLLECTIONS.bulletins.storageKey, []).map(row => row.id)).toContain(parent.id);
    expect(store.get<any[]>(COLLECTIONS.bulletinStories.storageKey, []).map(row => row.id)).toContain(story.id);
    expect(store.get<any[]>(COLLECTIONS.media.storageKey, [])).toHaveLength(205);
    expect(referenceBatchSizes).toEqual([200, 5]);
    expect(events.filter(event => event.type === 'data-changed').map(event => event.type === 'data-changed' ? event.collections : [])).toEqual([
      ['bulletins', 'bulletinStories'], ['media'], ['media'],
    ]);

    const eventCount = events.length;
    await store.loadCollectionContext('bulletins', parent.id);
    expect(events).toHaveLength(eventCount);
    expect(referenceBatchSizes).toEqual([200, 5, 200, 5]);
  } finally { store.stop(); }
});

it('hydrates every collection page once before complete-screen calculations', async () => {
  const first = { c: 'tasks' as const, id: 'task-first', v: 1, p: 0, d: { id: 'task-first', title: 'أولى' } };
  const second = { c: 'tasks' as const, id: 'task-second', v: 1, p: 1, d: { id: 'task-second', title: 'ثانية' } };
  const third = { c: 'tasks' as const, id: 'task-third', v: 1, p: 2, d: { id: 'task-third', title: 'ثالثة' } };
  let calls = 0;
  const transport = (async (url: string) => {
    if (url === '/api/v1/data') return { rev: 1, collections: { tasks: [first] }, windows: { tasks: { cursor: '0~task-first', hasMore: true } } };
    if (url.includes('/collections/tasks')) {
      calls += 1;
      return calls === 1
        ? { rows: [second], cursor: '1~task-second', hasMore: true }
        : { rows: [third], cursor: '2~task-third', hasMore: false };
    }
    throw new Error(`unexpected ${url}`);
  }) as Transport;
  const store = new DataStore(transport, false);
  try {
    await store.start('editor');
    await store.loadAllCollection('tasks');
    expect(store.get<any[]>(COLLECTIONS.tasks.storageKey, []).map(task => task.id)).toEqual(['task-first', 'task-second', 'task-third']);
    expect(store.collectionHasMore('tasks')).toBe(false);
    expect(calls).toBe(2);
  } finally { store.stop(); }
});

class FakeConnectivity implements Connectivity {
  online = true;
  private listeners = new Set<(online: boolean) => void>();
  isOnline() {
    return this.online;
  }
  subscribe(listener: (online: boolean) => void) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }
  set(online: boolean) {
    this.online = online;
    this.listeners.forEach((l) => l(online));
  }
}

function harness(opts: { latencyMs?: number } = {}) {
  const net = new FakeConnectivity();
  let reachable = true;
  let inFlight = 0;
  let maxInFlight = 0;
  const syncBodies: SyncOp[][] = [];
  let rev = 1;
  const transport = (async (url: string, init: any = {}) => {
    if (url === '/api/v1/data') {
      return { rev, dbId: 'db-1', collections: { guests: [{ c: 'guests', id: 'gst-1', v: 1, p: 0, d: { id: 'gst-1', fullName: 'ضيف' } }] } };
    }
    if (url.startsWith('/api/v1/data/changes')) {
      if (!reachable || !net.online) throw new TypeError('Failed to fetch');
      return { rev, dbId: 'db-1', reset: false, changes: [] };
    }
    if (url === '/api/v1/data/sync') {
      inFlight++;
      maxInFlight = Math.max(maxInFlight, inFlight);
      try {
        if (opts.latencyMs) await new Promise((r) => setTimeout(r, opts.latencyMs));
        // A real browser fails every request while offline, whatever navigator.onLine says.
        if (!reachable || !net.online) throw new TypeError('Failed to fetch');
        const ops: SyncOp[] = init.json.ops;
        syncBodies.push(ops);
        rev++;
        return {
          rev,
          dbId: 'db-1',
          results: ops.map((op) => ({ ok: true, row: { c: op.c, id: op.id, v: (op.baseV ?? 0) + 1, p: op.p ?? 0, d: op.d } })),
        };
      } finally {
        inFlight--;
      }
    }
    throw new Error(`unexpected ${url}`);
  }) as Transport;
  let syncCalls = 0;
  const counted = (async (url: string, init?: any) => {
    if (url === '/api/v1/data/sync') syncCalls++;
    return transport(url, init);
  }) as Transport;
  const store = new DataStore(counted, false, { connectivity: net, random: () => 0.5 });
  const events: DataStoreEvent[] = [];
  store.subscribe((e) => events.push(e));
  return {
    store,
    net,
    events,
    syncBodies,
    get syncCalls() {
      return syncCalls;
    },
    get maxInFlight() {
      return maxInFlight;
    },
    setReachable(v: boolean) {
      reachable = v;
    },
  };
}

function rename(store: DataStore, id: string, fullName: string) {
  const list = store.get<any[]>(GUESTS, []);
  const idx = list.findIndex((g) => g.id === id);
  if (idx === -1) list.push({ id, fullName });
  else list[idx] = { ...list[idx], fullName };
  store.set(GUESTS, list);
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

it('removes cached rows and pending edits when the server revokes a module', async () => {
  const episode = { c: 'episodes', id: 'ep-example', v: 1, p: 0, d: { id: 'ep-example', title: 'حلقة' } };
  const net = new FakeConnectivity();
  let restricted = false;
  const transport = (async (url: string) => {
    if (url === '/api/v1/data') return {
      rev: restricted ? 2 : 1,
      access: restricted ? 'restricted' : 'open',
      modules: { programmes: !restricted, assignments: true },
      collections: { episodes: restricted ? [] : [episode] },
    };
    if (url.startsWith('/api/v1/data/changes')) return { rev: 2, reset: true };
    if (url === '/api/v1/data/sync') throw new TypeError('Temporary connection loss during the write');
    throw new Error(`Unexpected request ${url}`);
  }) as Transport;
  const store = new DataStore(transport, false, { connectivity: net });
  try {
    await store.start('producer');
    const episodes = COLLECTIONS.episodes.storageKey;
    expect(store.get(episodes, [])).toEqual([episode.d]);
    store.set(episodes, [{ ...episode.d, title: 'تعديل معلّق' }]);
    expect(store.pendingCount()).toBe(1);
    restricted = true;
    await store.pull();
    expect(store.moduleAvailability('producer', 'programmes')).toBe(false);
    expect(store.get(episodes, [])).toEqual([]);
    expect(store.pendingCount()).toBe(0);
  } finally {
    store.stop();
  }
});

describe('sync while the connection is down', () => {
  it.each(['changes', 'reset'])('releases a stalled %s read, coalesces queued pulls and applies the scope update', async stalled => {
    let reads = 0, snapshots = 0;
    let stuck: AbortSignal | undefined;
    const transport = (async (url: string, init?: RequestInit) => {
      const initial = url === '/api/v1/data';
      if (initial) snapshots++; else reads++;
      if ((stalled === 'changes' && !initial && reads === 1) || (stalled === 'reset' && initial && snapshots === 2)) {
        stuck = init!.signal!;
        return new Promise((_, reject) => stuck!.addEventListener('abort', () => reject(stuck!.reason), { once: true }));
      }
      if (initial) return {
        rev: snapshots === 1 ? 1 : 2, dbId: 'db-1', access: snapshots === 1 ? 'open' : 'restricted',
        modules: { programmes: snapshots === 1 }, collections: {},
      };
      return { rev: 2, dbId: 'db-1', reset: true };
    }) as Transport;
    const store = new DataStore(transport, false);
    try {
      await store.start('editor');
      const first = store.pull();
      await vi.advanceTimersByTimeAsync(1);
      expect(stuck?.aborted).toBe(false);
      await store.pull();
      await store.pull();
      expect(reads).toBe(1);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(stuck?.aborted).toBe(true);
      await first;
      expect(reads).toBe(2);
      expect(store.moduleAvailability('editor', 'programmes')).toBe(false);
      expect(store.syncState().online).toBe(true);
    } finally { store.stop(); }
  });

  it('aborts a stalled pull on logout without using its queued retry for another account', async () => {
    let reads = 0;
    let stuck: AbortSignal | undefined;
    const transport = (async (url: string, init?: RequestInit) => {
      if (url === '/api/v1/data') return { rev: 1, dbId: 'db', collections: {} };
      reads++;
      stuck = init!.signal!;
      return new Promise((_, reject) => stuck!.addEventListener('abort', () => reject(stuck!.reason), { once: true }));
    }) as Transport;
    const store = new DataStore(transport, false);
    try {
      await store.start('first');
      const pulling = store.pull();
      await store.pull();
      await store.start('second');
      expect(stuck?.aborted).toBe(true);
      await pulling;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(reads).toBe(1);
      expect(store.syncState().online).toBe(true);
    } finally { store.stop(); }
  });

  it('aborts and ignores a late sync response after the signed-in user logs out', async () => {
    const net = new FakeConnectivity();
    let resolveSync: ((value: any) => void) | undefined;
    let syncSignal: AbortSignal | undefined;
    const transport = (async (url: string, init: any = {}) => {
      if (url === '/api/v1/data') return {
        rev: 1, dbId: 'db-1',
        collections: { guests: [{ c: 'guests', id: 'gst-1', v: 1, p: 0, d: { id: 'gst-1', fullName: 'المستخدم الحالي' } }] },
      };
      if (url.startsWith('/api/v1/data/changes')) return { rev: 1, dbId: 'db-1', reset: false, changes: [] };
      if (url === '/api/v1/data/sync') {
        syncSignal = init.signal;
        return new Promise(resolve => { resolveSync = resolve; });
      }
      throw new Error(`unexpected ${url}`);
    }) as Transport;
    const store = new DataStore(transport, false, { connectivity: net });
    try {
      await store.start('user-1');
      rename(store, 'gst-1', 'تعديل من المستخدم الأول');
      const sending = store.flush();
      expect(syncSignal).toBeDefined();
      store.stop();
      expect(syncSignal?.aborted).toBe(true);

      await store.start('user-2');
      resolveSync?.({
        rev: 2, dbId: 'db-1',
        results: [{ ok: true, row: { c: 'guests', id: 'gst-1', v: 2, p: 0, d: { id: 'gst-1', fullName: 'رد متأخر من المستخدم الأول' } } }],
      });
      await sending;
      expect(store.get<any[]>(GUESTS, [])[0].fullName).toBe('المستخدم الحالي');
      expect(store.pendingCount()).toBe(0);
    } finally {
      store.stop();
    }
  });

  it('backs off exponentially when the network fails but the browser claims to be online', async () => {
    const h = harness();
    await h.store.start('u1');
    h.setReachable(false);

    rename(h.store, 'gst-1', 'تعديل بلا شبكة');
    await vi.advanceTimersByTimeAsync(60_000);
    // 1s, 2s, 4s, 8s, 16s, 32s… (jittered to 75%): a handful of attempts a minute, not thousands.
    expect(h.syncCalls).toBeGreaterThan(1);
    expect(h.syncCalls).toBeLessThanOrEqual(8);

    // Later the gap reaches the cap and stays there.
    const before = h.syncCalls;
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.syncCalls - before).toBeLessThanOrEqual(Math.ceil((10 * 60_000) / (RETRY_MAX_MS / 2)) + 1);
    expect(h.store.pendingCount()).toBe(1);
    expect(h.store.syncState().retryAt).not.toBeNull();

    // New edits while waiting do not trigger extra requests.
    const mid = h.syncCalls;
    for (let i = 0; i < 20; i++) rename(h.store, 'gst-1', `كتابة ${i}`);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.syncCalls).toBe(mid);

    // Network back: the next scheduled retry sends the latest text and the queue empties.
    h.setReachable(true);
    await vi.advanceTimersByTimeAsync(RETRY_MAX_MS);
    expect(h.store.pendingCount()).toBe(0);
    expect(h.syncBodies.at(-1)![0].d.fullName).toBe('كتابة 19');
  });

  it('pauses while the browser is offline and flushes in order on the online event', async () => {
    const h = harness();
    await h.store.start('u1');
    h.net.set(false);

    rename(h.store, 'gst-1', 'أول تعديل');
    rename(h.store, 'gst-new', 'ضيف جديد من الميدان');
    rename(h.store, 'gst-1', 'ثاني تعديل');

    // Ten minutes offline: only the occasional probe in case navigator.onLine is wrong.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.syncCalls).toBeLessThanOrEqual(Math.ceil((10 * 60_000) / (OFFLINE_PROBE_MS / 2)));
    expect(h.store.pendingCount()).toBe(2);
    const status = h.events.filter((e) => e.type === 'sync-status').at(-1) as Extract<DataStoreEvent, { type: 'sync-status' }>;
    expect(status).toMatchObject({ pending: 2, browserOnline: false });

    const before = h.syncCalls;
    h.net.set(true);
    await vi.advanceTimersByTimeAsync(1000);
    expect(h.syncCalls).toBe(before + 1);
    expect(h.store.pendingCount()).toBe(0);
    const sent = h.syncBodies.at(-1)!;
    expect(sent.map((op) => op.id)).toEqual(['gst-1', 'gst-new']);
    expect(sent[0].d.fullName).toBe('ثاني تعديل');
    expect(h.store.get<any[]>(GUESTS, []).map((g) => g.fullName)).toEqual(['ثاني تعديل', 'ضيف جديد من الميدان']);
  });

  it('answers a waiting form at once with "queued" instead of spinning for 12 seconds', async () => {
    const h = harness();
    await h.store.start('u1');
    h.net.set(false);
    rename(h.store, 'gst-1', 'محفوظ محلياً');
    const outcome = await h.store.awaitWrite('guests', 'gst-1');
    expect(outcome).toMatchObject({ ok: false, pending: true, queued: true });
    expect(outcome.message).toContain('عند عودة الاتصال');
    expect(await h.store.settle()).toBe(false);
    expect(h.syncCalls).toBe(0);

    // Browser online but the request fails: the form learns after that single attempt.
    h.setReachable(false);
    h.net.set(true);
    const waiting = h.store.awaitWrite('guests', 'gst-1');
    await vi.advanceTimersByTimeAsync(1000);
    await expect(waiting).resolves.toMatchObject({ queued: true });
    expect(h.syncCalls).toBe(1);
    // Now in backoff after a network failure: answered at once, no extra request.
    await expect(h.store.awaitWrite('guests', 'gst-1')).resolves.toMatchObject({ queued: true });
    expect(h.syncCalls).toBe(1);

    // Back online: a fresh wait resolves ok once the server stores it.
    h.setReachable(true);
    h.net.set(true);
    const confirmed = h.store.awaitWrite('guests', 'gst-1');
    await vi.advanceTimersByTimeAsync(1000);
    await expect(confirmed).resolves.toEqual({ ok: true });
  });

  it('never has two sync requests in flight', async () => {
    const h = harness({ latencyMs: 800 });
    await h.store.start('u1');
    for (let i = 0; i < 10; i++) {
      rename(h.store, 'gst-1', `نص ${i}`);
      void h.store.flush();
      void h.store.awaitWrite('guests', 'gst-1');
      await vi.advanceTimersByTimeAsync(150);
    }
    const settled = h.store.settle();
    await vi.advanceTimersByTimeAsync(5000);
    expect(await settled).toBe(true);
    expect(h.maxInFlight).toBe(1);
    expect(h.syncBodies.at(-1)![0].d.fullName).toBe('نص 9');
  });

  it('an explicit retry is sent even while waiting out the backoff', async () => {
    const h = harness();
    await h.store.start('u1');
    h.setReachable(false);
    rename(h.store, 'gst-1', 'إعادة يدوية');
    await vi.advanceTimersByTimeAsync(20_000);
    h.setReachable(true);
    const before = h.syncCalls;
    await h.store.flush(); // waits for the scheduled retry
    expect(h.syncCalls).toBe(before);
    await h.store.flush({ force: true });
    expect(h.syncCalls).toBe(before + 1);
    expect(h.store.pendingCount()).toBe(0);
  });
});

it('does not replace a newer collaborator update with an older in-flight reference or search result', async () => {
  const older = { c: 'tasks' as const, id: 'task-concurrent-read', v: 1, p: 0, d: { id: 'task-concurrent-read', title: 'نسخة سابقة', status: 'TODO' } };
  const newer = { ...older, v: 2, d: { ...older.d, title: 'تحديث الزميل', status: 'COMPLETED' } };
  let resolveReferences!: (value: unknown) => void;
  const pendingReferences = new Promise(resolve => { resolveReferences = resolve; });
  const transport = (async (url: string) => {
    if (url === '/api/v1/data') return { dbId: 'concurrent-reads', rev: 1, collections: { tasks: [older] } };
    if (url === '/api/v1/data/references') return pendingReferences;
    if (url.startsWith('/api/v1/data/changes')) return { rev: 2, reset: false, changes: [newer] };
    throw new Error(`unexpected ${url}`);
  }) as Transport;
  const store = new DataStore(transport, false);
  try {
    await store.start('editor');
    const referenceRead = store.loadReferences('tasks', [older.id]);
    await store.pull();
    expect(store.get<any[]>(COLLECTIONS.tasks.storageKey, [])[0]).toMatchObject(newer.d);
    resolveReferences({ success: true, rows: [older] });
    await referenceRead;
    expect(store.get<any[]>(COLLECTIONS.tasks.storageKey, [])[0]).toMatchObject(newer.d);
    store.mergeSearchRows([older]);
    expect(store.get<any[]>(COLLECTIONS.tasks.storageKey, [])[0]).toMatchObject(newer.d);
  } finally { store.stop(); }
});

it('settles pending awaitWrite promises immediately when stop() clears the store', async () => {
  const net = new FakeConnectivity();
  const transport = (async (url: string) => {
    if (url === '/api/v1/data') return { dbId: 'waiter-stop', rev: 1, collections: { guests: [] } };
    if (url.startsWith('/api/v1/data/changes')) return { rev: 1, dbId: 'waiter-stop', reset: false, changes: [] };
    if (url === '/api/v1/data/sync') return new Promise(() => undefined); // never resolves
    throw new Error(`unexpected ${url}`);
  }) as Transport;
  const store = new DataStore(transport, false, { connectivity: net });
  await store.start('u1');
  rename(store, 'gst-waiter', 'قيد الانتظار');
  const pendingOutcome = store.awaitWrite('guests', 'gst-waiter', 60_000);
  store.stop();
  const outcome = await pendingOutcome;
  expect(outcome.ok).toBe(false);
  expect(outcome.message).toContain('انتهت الجلسة');
});
