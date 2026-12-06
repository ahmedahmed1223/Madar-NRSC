import { afterEach, expect, it, vi } from 'vitest';
import { DataStore, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS } from '../../src/shared/collections';

const journalKey = 'nrcs_recent_writes_v1';
const guests = COLLECTIONS.guests.storageKey;
const aliceGuest = { id: 'g-alice', fullName: 'ضيف القسم الأول' };

function fixture(dbId: string, rev: number) {
  const entries = new Map<string, string>();
  const storage = {
    getItem: (key: string) => entries.get(key) ?? null,
    setItem: (key: string, value: string) => { entries.set(key, value); },
    removeItem: (key: string) => { entries.delete(key); },
  };
  vi.stubGlobal('localStorage', storage);
  const transport = vi.fn(async (url: string) => {
    if (url === '/api/v1/data') return { rev, dbId, collections: { guests: [] } };
    throw new Error('Unexpected sync request');
  });
  const store = new DataStore(transport as Transport, false, {
    connectivity: { isOnline: () => false, subscribe: () => () => {} },
  });
  return { store, storage };
}

afterEach(() => vi.unstubAllGlobals());

it.each([
  { user: 'bob', db: 'station', recovered: false },
  { user: 'alice', db: 'different-station', recovered: false },
  { user: 'alice', db: 'station', recovered: true },
])('only recovers recent confirmations for their original account and database: $user / $db', async ({ user, db, recovered }) => {
  const { store, storage } = fixture(db, 2);
  storage.setItem(journalKey, JSON.stringify({
    userId: 'alice', dbId: 'station', rev: 5,
    entries: [{ c: 'guests', id: aliceGuest.id, op: 'upsert', d: aliceGuest, p: 0, v: 1, at: Date.now() }],
  }));
  try {
    await store.start(user);
    expect(store.get(guests, [])).toEqual(recovered ? [aliceGuest] : []);
    expect(store.pendingCount()).toBe(recovered ? 1 : 0);
    expect(storage.getItem(journalKey) === null).toBe(recovered);
  } finally {
    store.stop();
  }
});
