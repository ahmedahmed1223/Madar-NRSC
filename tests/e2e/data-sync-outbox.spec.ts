import { expect, test } from '@playwright/test';
import { build } from 'esbuild';
import type { BrowserContext, Page } from '@playwright/test';
import type { EntityRow, SyncOp } from '../../src/shared/collections';

const origin = 'http://localhost:3918';
const legacyKey = 'nrcs_pending_sync_v3';
let bundle: string;
test.beforeAll(async () => {
  const result = await build({ entryPoints: ['src/services/dataStore.ts'], bundle: true, format: 'esm', write: false });
  bundle = result.outputFiles[0].text;
});

async function fixture(context: BrowserContext, beforeFirstSync?: () => Promise<false | void>, sessionEndsAfter?: number) {
  const sent: { syncScope?: { userId: string; dbId: string }; ops: SyncOp[] }[] = [];
  const databases = new Map<string, { rev: number; guests: Map<string, EntityRow> }>();
  await context.route(origin + '/**', async route => {
    const url = new URL(route.request().url());
    if (url.pathname === '/') return route.fulfill({ contentType: 'text/html', body: '<!DOCTYPE html><meta charset="utf-8">' });
    if (url.pathname === '/store.js') return route.fulfill({ contentType: 'text/javascript', body: bundle });
    const dbId = url.searchParams.get('db') ?? 'db-1';
    const database = databases.get(dbId) ?? { rev: 1, guests: new Map<string, EntityRow>([
      ['guest-current', { c: 'guests', id: 'guest-current', v: 2, p: 0, d: { id: 'guest-current', fullName: 'الخادم' } }],
    ]) };
    databases.set(dbId, database);
    if (url.pathname === '/api/v1/data') {
      return route.fulfill({ json: { rev: database.rev, dbId, collections: { guests: [...database.guests.values()] } } });
    }
    if (url.pathname === '/api/v1/data/changes') return route.fulfill({ json: { rev: database.rev, dbId, reset: false, changes: [] } });
    if (url.pathname === '/api/v1/data/sync') {
      const body = route.request().postDataJSON();
      sent.push(body);
      if (sent.length === 1 && beforeFirstSync && await beforeFirstSync() !== false) {
        return route.abort().catch(() => undefined);
      }
      const results = body.ops.map((op: SyncOp, index: number) => {
        if (sent.length === 1 && sessionEndsAfter !== undefined && index >= sessionEndsAfter) {
          return { ok: false, code: 'SYNC_SESSION_CHANGED', message: 'تغيّرت جلسة المزامنة' };
        }
        const existing = database.guests.get(op.id);
        if (existing && op.baseV !== existing.v) {
          return { ok: false, code: 'CONFLICT', message: 'النسخة تغيّرت', current: existing };
        }
        const row = { c: op.c, id: op.id, v: (existing?.v ?? 0) + 1, p: op.p ?? 0, d: op.d, deleted: op.op === 'delete' };
        if (row.deleted) database.guests.delete(op.id);
        else database.guests.set(op.id, row);
        database.rev++;
        return { ok: true, row };
      });
      return route.fulfill({ json: { rev: database.rev, dbId, results } });
    }
    return route.abort();
  });
  return sent;
}

async function start(page: Page, userId = 'editor-a', dbId = 'db-1') {
  await page.goto(origin);
  return page.evaluate(async ({ userId, dbId }) => {
    const { DataStore } = await import('/store.js' as string);
    const transport = async (path: string, init: RequestInit & { json?: unknown } = {}) => {
      const url = new URL(path, location.href);
      url.searchParams.set('db', dbId);
      const { json, ...request } = init;
      const response = await fetch(url, { ...request, body: json === undefined ? undefined : JSON.stringify(json) });
      return response.json();
    };
    let online = false;
    let changed: ((value: boolean) => void) | undefined;
    const store = new DataStore(transport, false, { connectivity: {
      isOnline: () => online,
      subscribe: (callback: typeof changed) => { changed = callback; return () => { changed = undefined; }; },
    } });
    const browser = window as any;
    browser.store = store;
    browser.reconnect = () => { online = true; changed?.(true); };
    browser.disconnect = () => { online = false; changed?.(false); };
    await store.start(userId);
    return store.get('nrcs_guests_v1', []).map((row: { id: string; fullName: string }) => [row.id, row.fullName]);
  }, { userId, dbId });
}

async function addGuest(page: Page, id: string) {
  return page.evaluate(async id => {
    const { store } = window as any;
    const key = 'nrcs_guests_v1';
    store.set(key, [...store.get(key, []), { id, fullName: id }]);
    return store.awaitWrite('guests', id);
  }, id);
}

async function drain(page: Page) {
  await page.evaluate(async () => {
    const { store, reconnect } = window as any;
    reconnect();
    await store.flush({ force: true });
    await store.settle();
  });
}

test('a phone without static AbortSignal helpers confirms a queued edit exactly once after reconnect', async ({ context, page }) => {
  const sent = await fixture(context);
  await page.addInitScript(() => {
    Object.defineProperty(AbortSignal, 'any', { value: undefined });
    Object.defineProperty(AbortSignal, 'timeout', { value: undefined });
  });
  await start(page);
  await addGuest(page, 'guest-phone');
  expect(sent).toHaveLength(0);
  await page.evaluate(async () => {
    const { reconnect, store } = window as any;
    reconnect();
    await store.flush({ force: true });
  });
  expect(sent.flatMap(batch => batch.ops.map(op => op.id))).toEqual(['guest-phone']);
  expect(await start(page)).toContainEqual(['guest-phone', 'guest-phone']);
  await drain(page);
  expect(sent).toHaveLength(1);
});

test('a legacy interrupted live command never starts a show on reconnect or blocks ordinary edits', async ({ context, page }) => {
  const sent = await fixture(context);
  await page.goto(origin);
  await page.evaluate(key => {
    localStorage.setItem('nrcs_recent_writes_v1', JSON.stringify({
      userId: 'editor-a', dbId: 'db-1', rev: 100, entries: [
        { c: 'onAir', id: 'old-live', op: 'upsert', v: 2, at: Date.now(),
          d: { id: 'old-live', episodeId: 'old-live', status: 'LIVE', currentSegmentId: 'first' } },
      ],
    }));
    localStorage.setItem(key, JSON.stringify({ userId: 'editor-a', ops: [
      { c: 'onAir', id: 'old-show', op: 'upsert', d: { id: 'old-show', episodeId: 'old-show', status: 'LIVE', currentSegmentId: 'first' } },
      { c: 'guests', id: 'guest-safe', op: 'upsert', d: { id: 'guest-safe', fullName: 'مسودة' } },
    ] }));
  }, legacyKey);
  expect(await start(page)).toContainEqual(['guest-safe', 'مسودة']);
  expect(await page.evaluate(() => (window as any).store.get('nrcs_onair_v1', []))).toEqual([]);
  await drain(page);
  await start(page);
  await drain(page);
  expect(sent.flatMap(batch => batch.ops).map(op => op.id)).toEqual(['guest-safe']);
});

test('migrates both owned legacy queues before reload and preserves stale-edit conflict checks', async ({ context, page }) => {
  const sent = await fixture(context);
  await page.goto(origin);
  await page.evaluate(key => {
    localStorage.setItem(key, JSON.stringify({ userId: 'editor-a', ops: [
      { c: 'guests', id: 'guest-current', op: 'upsert', baseV: 1, d: { id: 'guest-current', fullName: 'مسودة' } },
      { c: 'guests', id: 'guest-scoped', op: 'upsert', d: { id: 'guest-scoped', fullName: 'مسودة قديمة' } },
    ] }));
    localStorage.setItem(key + ':editor-a', JSON.stringify({ userId: 'editor-a', ops: [
      { c: 'guests', id: 'guest-scoped', op: 'upsert', d: { id: 'guest-scoped', fullName: 'مسودة ثانية' } },
    ] }));
    localStorage.setItem(key + ':editor-b', JSON.stringify({ userId: 'editor-b', ops: [
      { c: 'guests', id: 'guest-other', op: 'upsert', d: { id: 'guest-other', fullName: 'موظف آخر' } },
    ] }));
  }, legacyKey);

  expect(await start(page)).toContainEqual(['guest-current', 'مسودة']);
  expect(await page.evaluate(key => [localStorage.getItem(key), localStorage.getItem(key + ':editor-a'), !!localStorage.getItem(key + ':editor-b')], legacyKey))
    .toEqual([null, null, true]);
  expect(await start(page, 'editor-a', 'db-2')).toEqual([['guest-current', 'الخادم']]);
  expect(await start(page)).toContainEqual(['guest-scoped', 'مسودة ثانية']);
  await drain(page);
  expect(sent.flatMap(batch => batch.ops).map(op => [op.id, op.baseV])).toEqual(expect.arrayContaining([['guest-current', 1], ['guest-scoped', undefined]]));
  expect(sent.flatMap(batch => batch.ops)).toHaveLength(2);
  expect(sent.every(batch => batch.syncScope?.userId === 'editor-a' && batch.syncScope.dbId === 'db-1')).toBe(true);
  expect(await page.evaluate(() => (window as any).store.get('nrcs_guests_v1', []).find((row: { id: string }) => row.id === 'guest-current').fullName)).toBe('الخادم');
});

test('retains edits across tab reloads and submits each queued edit only once across tabs', async ({ context, page }) => {
  const sent = await fixture(context);
  const second = await context.newPage();
  await Promise.all([start(page), start(second)]);
  expect(await addGuest(page, 'guest-first')).toMatchObject({ queued: true });
  expect(await addGuest(second, 'guest-second')).toMatchObject({ queued: true });
  expect(await page.evaluate(key => localStorage.getItem(key + ':editor-a'), legacyKey)).toBeNull();
  const recovered = await Promise.all([start(page), start(second)]);
  for (const rows of recovered) {
    expect(rows).toContainEqual(['guest-first', 'guest-first']);
    expect(rows).toContainEqual(['guest-second', 'guest-second']);
  }
  const outsider = await context.newPage();
  expect(await start(outsider, 'editor-b')).toEqual([['guest-current', 'الخادم']]);
  await drain(outsider);
  expect(sent).toHaveLength(0);
  await Promise.all([drain(page), drain(second)]);
  expect(sent.flatMap(batch => batch.ops).map(op => op.id).sort()).toEqual(['guest-first', 'guest-second']);
  expect(await start(page)).toHaveLength(3);
  expect(await page.evaluate(() => (window as any).store.pendingCount())).toBe(0);
  expect(await start(page, 'editor-a', 'db-2')).toEqual([['guest-current', 'الخادم']]);
  await drain(page);
  expect(sent.flatMap(batch => batch.ops)).toHaveLength(2);
});

test('leaves the legacy queue recoverable when IndexedDB cannot open and reports undurable edits', async ({ context, page }) => {
  await fixture(context);
  await page.goto(origin);
  await page.evaluate(key => {
    localStorage.setItem(key, JSON.stringify({ userId: 'editor-a', ops: [
      { c: 'guests', id: 'guest-legacy', op: 'upsert', d: { id: 'guest-legacy', fullName: 'مسودة' } },
    ] }));
    sessionStorage.setItem('block-outbox', '1');
  }, legacyKey);
  await page.addInitScript(() => {
    if (!sessionStorage.getItem('block-outbox')) return;
    indexedDB.open = () => { throw new DOMException('Storage blocked', 'SecurityError'); };
  });
  await start(page);
  expect(await addGuest(page, 'guest-volatile')).toMatchObject({ pending: true, message: expect.stringContaining('تعذّر حفظ') });
  expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toContain('guest-legacy');
  await page.evaluate(() => sessionStorage.removeItem('block-outbox'));
  expect(await start(page)).toContainEqual(['guest-legacy', 'مسودة']);
  expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toBeNull();
});

test('sends independent edits to one row in durable order when the later tab reconnects', async ({ context, page }) => {
  const sent = await fixture(context);
  const second = await context.newPage();
  await Promise.all([start(page), start(second)]);
  for (const [tab, title] of [[page, 'أول تعديل'], [second, 'ثاني تعديل']] as const) {
    const result = await tab.evaluate(async fullName => {
      const { store } = window as any;
      const key = 'nrcs_guests_v1';
      store.set(key, store.get(key, []).map((row: { id: string }) => ({ ...row, fullName })));
      return store.awaitWrite('guests', 'guest-current');
    }, title);
    expect(result).toMatchObject({ queued: true });
  }
  await second.evaluate(() => {
    const runtime = window as any;
    runtime.conflicts = [];
    runtime.store.subscribe((event: { type: string; code?: string }) => {
      if (event.type === 'sync-error' && event.code === 'CONFLICT') runtime.conflicts.push(event);
    });
  });
  await drain(second);
  expect(sent.flatMap(batch => batch.ops).map(op => [op.d.fullName, op.baseV])).toEqual([
    ['أول تعديل', 2], ['ثاني تعديل', 2],
  ]);
  expect(await second.evaluate(() => (window as any).conflicts)).toHaveLength(1);
  expect(await start(page)).toContainEqual(['guest-current', 'أول تعديل']);
});

test('replays an in-flight delete after reload with the original row version', async ({ context, page }) => {
  let started!: () => void;
  const received = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const sent = await fixture(context, async () => { started(); await blocked; });
  try {
    await start(page);
    await page.evaluate(() => {
      const { store, reconnect } = window as any;
      store.set('nrcs_guests_v1', []);
      reconnect();
      void store.flush({ force: true });
    });
    await received;
    expect(await start(page)).toEqual([]);
    release();
    await drain(page);
    expect(sent).toHaveLength(2);
    expect(sent.map(batch => batch.ops[0])).toEqual([
      expect.objectContaining({ id: 'guest-current', op: 'delete', baseV: 2 }),
      expect.objectContaining({ id: 'guest-current', op: 'delete', baseV: 2 }),
    ]);
    expect(await start(page)).toEqual([]);
    expect(await page.evaluate(() => (window as any).store.pendingCount())).toBe(0);
  } finally { release(); }
});

test('rebases a linked edit when its interrupted predecessor succeeds after reload', async ({ context, page }) => {
  let started!: () => void;
  const received = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const sent = await fixture(context, async () => { started(); await blocked; });

  try {
    await start(page);
    await page.evaluate(() => {
      const { store, reconnect } = window as any;
      store.set('nrcs_guests_v1', [{ id: 'guest-current', fullName: 'التعديل الأول' }]);
      reconnect();
      void store.flush({ force: true });
    });
    await received;
    const outcome = await page.evaluate(async () => {
      const { store, disconnect } = window as any;
      disconnect();
      store.set('nrcs_guests_v1', [{ id: 'guest-current', fullName: 'التعديل الأحدث' }]);
      return store.awaitWrite('guests', 'guest-current');
    });
    expect(outcome).toMatchObject({ queued: true });
    await start(page);
    release();
    await drain(page);

    expect(sent.flatMap(batch => batch.ops).map(op => [op.d.fullName, op.baseV])).toEqual([
      ['التعديل الأول', 2], ['التعديل الأول', 2], ['التعديل الأحدث', 3],
    ]);
    expect(await start(page)).toContainEqual(['guest-current', 'التعديل الأحدث']);
    expect(await page.evaluate(() => (window as any).store.pendingCount())).toBe(0);
  } finally {
    release();
  }
});

test('keeps the unsent suffix durable when a session changes mid-batch', async ({ context, page }) => {
  const sent = await fixture(context, undefined, 1);
  await start(page);
  for (const id of ['guest-committed', 'guest-remaining-a', 'guest-remaining-b']) {
    expect(await addGuest(page, id)).toMatchObject({ queued: true });
  }

  await drain(page);
  expect(sent).toHaveLength(1);
  expect(await page.evaluate(() => {
    const { store } = window as any;
    return { pending: store.pendingCount(), online: store.isServerOnline(), settled: store.hasPendingWrite('guests', 'guest-committed') };
  })).toEqual({ pending: 2, online: false, settled: false });

  expect(await start(page)).toEqual(expect.arrayContaining([
    ['guest-committed', 'guest-committed'],
    ['guest-remaining-a', 'guest-remaining-a'],
    ['guest-remaining-b', 'guest-remaining-b'],
  ]));
  await drain(page);
  expect(sent.map(batch => batch.ops.map(op => op.id))).toEqual([
    ['guest-committed', 'guest-remaining-a', 'guest-remaining-b'],
    ['guest-remaining-a', 'guest-remaining-b'],
  ]);
});

test('a late pre-save revision cannot resume a batch stopped by a session change', async ({ context, page }) => {
  const sent = await fixture(context, undefined, 1);
  await start(page);
  for (const id of ['guest-first', 'guest-unsent']) {
    expect(await addGuest(page, id)).toMatchObject({ queued: true });
  }
  // Reconnection starts the read and the write together. Hold revision 1 until
  // the first row has committed at revision 2 and the session has ended.
  let release!: () => void;
  const delayed = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/api/v1/data/changes?*', async route => {
    await delayed;
    await route.fulfill({json: { rev: 1, dbId: 'db-1', reset: false, changes: [] }});
  }, {times: 1});
  const read = page.waitForRequest('**/api/v1/data/changes?*');
  try {
    await Promise.all([read, drain(page)]);
    expect(sent).toHaveLength(1);
  } finally { release(); }
  await page.waitForFunction(() => !(window as any).store.pulling);
  await page.evaluate(() => (window as any).store.flush());
  expect(sent).toHaveLength(1);
  expect(await page.evaluate(() => (window as any).store.pendingCount())).toBe(1);
  expect(await page.evaluate(() => (window as any).store.awaitWrite('guests','guest-unsent')))
    .toMatchObject({ok:false,queued:true,message:expect.stringContaining('الحساب الأصلي')});
  await page.evaluate(() => (window as any).store.flush({force:true}));
  expect(sent.map(batch => batch.ops.map(op => op.id))).toEqual([['guest-first','guest-unsent'],['guest-unsent']]);
  expect(await page.evaluate(() => (window as any).store.pendingCount())).toBe(0);
});

test('resolves a waiting form with the confirmation recorded by a peer tab', async ({ context, page }) => {
  let started!: () => void;
  const received = new Promise<void>(resolve => { started = resolve; });
  let release!: () => void;
  const blocked = new Promise<void>(resolve => { release = resolve; });
  const sent = await fixture(context, async () => {
    started();
    await blocked;
    return false;
  });
  const second = await context.newPage();
  try {
    await start(page);
    expect(await addGuest(page, 'guest-peer')).toMatchObject({ queued: true });
    expect(await start(second)).toContainEqual(['guest-peer', 'guest-peer']);
    const firstDrain = drain(page);
    await received;
    const waiting = second.evaluate(async () => {
      const browser = window as any;
      browser.reconnect();
      const result = browser.store.awaitWrite('guests', 'guest-peer');
      browser.waiterRegistered = true;
      return result;
    });
    await second.waitForFunction(() => (window as any).waiterRegistered === true);
    release();
    expect(await waiting).toEqual({ ok: true });
    await firstDrain;
    expect(sent.flatMap(batch => batch.ops)).toHaveLength(1);
  } finally {
    release();
  }
});

test('keeps the legacy source when the browser cannot hash its migration marker', async ({ context, page }) => {
  await fixture(context);
  await page.goto(origin);
  await page.evaluate(key => {
    localStorage.setItem(key, JSON.stringify({ userId: 'editor-a', ops: [
      { c: 'guests', id: 'guest-legacy-secure', op: 'upsert', d: { id: 'guest-legacy-secure', fullName: 'مسودة' } },
    ] }));
    sessionStorage.setItem('disable-digest', '1');
  }, legacyKey);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('disable-digest')) Object.defineProperty(crypto, 'subtle', { value: undefined });
  });

  expect(await start(page)).toEqual([['guest-current', 'الخادم']]);
  expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toContain('guest-legacy-secure');
  await page.evaluate(() => sessionStorage.removeItem('disable-digest'));
  expect(await start(page)).toContainEqual(['guest-legacy-secure', 'مسودة']);
  expect(await page.evaluate(key => localStorage.getItem(key), legacyKey)).toBeNull();
});
