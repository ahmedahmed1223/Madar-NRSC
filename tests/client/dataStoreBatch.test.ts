import { expect, it, vi } from 'vitest';
import { DataStore, type DataStoreEvent, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS, type EntityRow } from '../../src/shared/collections';

const key = COLLECTIONS.tasks.storageKey;
const task = (i: number, v = 1, p = i): EntityRow => ({ c: 'tasks', id: `task-batch-${i}`, v, p, d: { id: `task-batch-${i}`, title: `اختبار ${i}`, version: v } });
const initial = Array.from({ length: 1000 }, (_, i) => task(i));
function makeStore(seed = initial) {
  let rev = 1;
  let changes: EntityRow[] = [];
  const transport: Transport = async <T>(url: string) => {
    if (url === '/api/v1/data') return { rev, dbId: 'batch-test', collections: { tasks: seed, categories: [{ c: 'categories', id: 'category-test', v: 1, p: 1, d: { id: 'category-test' } }] } } as T;
    if (url.startsWith('/api/v1/data/changes')) return { rev, dbId: 'batch-test', reset: false, changes } as T;
    throw new Error(`Unexpected request: ${url}`);
  };
  const store = new DataStore(transport, false);
  return { store, pull: async (next: EntityRow[]) => { changes = next; rev += 1; await store.pull(); } };
}

it.each(['pull', 'merge'] as const)('copies the large immutable task list at most once for a batch of existing updates (%s)', async operation => {
  const { store, pull } = makeStore();
  await store.start('synthetic');
  const previous = store.getSnapshot<any[]>(key, []);
  const unrelated = store.getSnapshot(COLLECTIONS.categories.storageKey, []);
  const batch = Array.from({ length: 100 }, (_, i) => task(i * 9, 2));
  const originalSlice = Array.prototype.slice;
  let fullListCopies = 0;
  const spy = vi.spyOn(Array.prototype, 'slice').mockImplementation(function(this: any[], start?: number, end?: number) {
    if (this.length === initial.length && this[0]?.id === initial[0].id && start === undefined && end === undefined) fullListCopies++;
    return originalSlice.call(this, start, end);
  });
  const events: DataStoreEvent[] = [];
  store.subscribe(e => events.push(e));
  try {
    if (operation === 'pull') await pull(batch);
    else store.mergeSearchRows(batch);
    expect(store.getSnapshot<any[]>(key, []).filter(row => row.version === 2)).toHaveLength(batch.length);
    expect(store.getSnapshot(COLLECTIONS.categories.storageKey, [])).toBe(unrelated);
  } finally { spy.mockRestore(); store.stop(); }
  expect(fullListCopies).toBeLessThanOrEqual(1);
  expect(previous.every(row => row.version === 1)).toBe(true);
  expect(unrelated).toEqual([{ id: 'category-test' }]);
  expect(events.filter(e => e.type === 'data-changed')).toEqual([{ type: 'data-changed', collections: ['tasks'], remote: true }]);
});

it('mixed batch matches individually applied revisions, preserves old snapshots and unaffected identity', async () => {
  const a = makeStore(), b = makeStore();
  await a.store.start('synthetic-a'); await b.store.start('synthetic-b');
  const before = a.store.getSnapshot<any[]>(key, []);
  const categories = a.store.getSnapshot(COLLECTIONS.categories.storageKey, []);
  const updates = Array.from({ length: 30 }, (_, i) => task(i * 3, 2));
  const changes = [
    ...updates.slice(0, 10), task(19, 2, 3000), task(1001, 1, 10.5),
    { ...task(12, 3), deleted: true, d: null }, task(19, 1), task(1001, 2, 40),
    ...updates.slice(10), task(1002, 1, -1), task(1003, 1, 4000),
  ];
  try {
    await a.pull(changes);
    for (const row of changes) await b.pull([row]);
    expect(a.store.getSnapshot(key, [])).toEqual(b.store.getSnapshot(key, []));
    expect(before).toEqual(initial.map(row => row.d));
    expect(a.store.getSnapshot(COLLECTIONS.categories.storageKey, [])).toBe(categories);
  } finally { a.store.stop(); b.store.stop(); }
});


it('does not mutate a snapshot observed reentrantly during a remote batch', async () => {
  const { store } = makeStore();
  await store.start('synthetic');
  const batch = Array.from({ length: 16 }, (_, i) => task(i, 2));
  let captured: any[] | undefined;
  Object.defineProperty(batch[1].d, 'probe', { enumerable: true, get() {
    captured ??= store.getSnapshot<any[]>(key, []);
    return 42;
  } });
  try {
    store.mergeSearchRows(batch);
    expect(captured).toBeDefined();
    expect(captured![0].version).toBe(2);
    expect(captured![1].version).toBe(1);
    const final = store.getSnapshot<any[]>(key, []);
    expect(final[1].version).toBe(2);
    expect(captured).not.toBe(final);
  } finally { store.stop(); }
});

it('preserves short-circuit lookup with a malformed late row and keeps metadata and snapshot aligned', async () => {
  const seed = initial.slice();
  seed[seed.length - 1] = { ...seed[seed.length - 1], d: null };
  const { store } = makeStore(seed);
  await store.start('synthetic');
  try {
    const batch = Array.from({ length: 16 }, (_, i) => task(i, 2));
    expect(() => store.mergeSearchRows(batch)).not.toThrow();
    const after = store.getSnapshot<any[]>(key, []);
    expect(after.slice(0, 16).every(row => row.version === 2)).toBe(true);
    expect(after.at(-1)).toBeNull();
    expect(store.confirmedRow('tasks', task(0).id)?.v).toBe(2);
    store.mergeSearchRows([task(0, 3)]);
    expect(store.getSnapshot<any[]>(key, [])[0].version).toBe(3);
  } finally { store.stop(); }
});
