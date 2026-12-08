import { expect, it } from 'vitest';
import { DataStore, type Connectivity, type DataStoreEvent, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS } from '../../src/shared/collections';

it('drops the request-only episode on browser disconnect even when background sync was already offline', async () => {
  const actor = 'producer';
  const dbId = 'request-episode-offline-db';
  const ordinary = { c: 'episodes', id: 'episode-in-first-page', p: 0, v: 1, d: { id: 'episode-in-first-page', title: 'عنوان الصفحة العادية' } };
  const scoped = { c: 'episodes', id: 'episode-from-older-page', p: 500, v: 1, d: { id: 'episode-from-older-page', title: 'عنوان الحلقة المحمية' } };
  let browserOnline = true;
  let browserConnectionChanged: (online: boolean) => void = () => {};
  const connectivity: Connectivity = {
    isOnline: () => browserOnline,
    subscribe: listener => { browserConnectionChanged = listener; return () => { browserConnectionChanged = () => {}; }; },
  };
  const calls: string[] = [];
  const transport = (async (url: string) => {
    calls.push(url);
    if (url === '/api/v1/data') return { rev: 1, dbId, collections: { episodes: [ordinary] }, windows: { episodes: { cursor: '0~' + ordinary.id, hasMore: true } } };
    if (url.startsWith('/api/v1/data/changes?')) throw new TypeError('background sync temporarily unavailable');
    if (url === '/api/v1/data/references') return { success: true, rows: [scoped], scope: { userId: actor, dbId } };
    throw new Error('Unexpected request: ' + url);
  }) as Transport;
  const store = new DataStore(transport, false, { connectivity });
  const events: DataStoreEvent[] = [];
  store.subscribe(event => events.push(event));
  const ids = () => store.get<{ id: string; title: string }[]>(COLLECTIONS.episodes.storageKey, []);
  try {
    await store.start(actor);
    expect(ids().map(row => row.id)).toEqual([ordinary.id]);
    await store.pull();
    expect(store.syncState()).toMatchObject({ online: false, browserOnline: true });
    await expect(store.loadScopedRequestEpisode(actor, scoped.id, new AbortController().signal)).resolves.toBe(true);
    expect(ids().map(row => row.id)).toEqual([ordinary.id, scoped.id]);
    events.length = 0;
    browserOnline = false;
    browserConnectionChanged(false);
    expect(store.syncState()).toMatchObject({ online: false, browserOnline: false });
    expect(ids().map(row => row.id)).toEqual([ordinary.id]);
    expect(ids().some(row => row.title === scoped.d.title)).toBe(false);
    expect(events.filter(event => event.type === 'data-changed')).toEqual([
      { type: 'data-changed', collections: ['episodes'], remote: true },
    ]);
    await expect(store.loadScopedRequestEpisode(actor, scoped.id, new AbortController().signal)).resolves.toBe(false);
    expect(calls.filter(url => url === '/api/v1/data/references')).toHaveLength(1);
    expect(calls).not.toContain('/api/v1/data/sync');
  } finally { store.stop(); }
});
