import { afterEach, expect, it, vi } from 'vitest';
import { DataStore, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS } from '../../src/shared/collections';
import type { WorkspaceRecord } from '../../src/services/workspaceRecords';

const scope = { userId: 'editor', dbId: 'desk' };
const news = Array.from({ length: 12 }, (_, i) => ({kind: 'news', id: 'news-' + i} as const));
const program: WorkspaceRecord = {kind: 'program', id: 'show-a'};
let store: DataStore;
afterEach(() => { store.stop(); vi.useRealTimers(); vi.unstubAllGlobals(); });

async function setup(reply: (collection: string, ids: string[]) => unknown) {
  const calls: {collection: string; ids: string[]; scope: typeof scope; projection: string}[] = [];
  vi.stubGlobal('localStorage', {getItem: () => null, setItem: () => {}, removeItem: () => {}});
  const request: Transport = async <T>(url: string, options?: {json?: unknown}) => {
    if (url === '/api/v1/data') return {rev: 1, dbId: scope.dbId, collections: {news: []}} as T;
    const body = options!.json as typeof calls[number];
    calls.push(body);
    return await reply(body.collection, body.ids) as T;
  };
  store = new DataStore(request, false);
  await store.start(scope.userId);
  return calls;
}

it('rechecks twelve tabs with one scoped read and no hydration of news', async () => {
  const calls = await setup((_, ids) => ({success: true, scope, titles: ids.map(id => ({id, title: id + ' عنوان'}))}));
  const names = await store.readWorkspaceTitles(scope.userId, news, new AbortController().signal);
  expect(calls).toEqual([{ collection: 'news', ids: news.map(x => x.id), scope, projection: 'workspace-titles' }]);
  expect(names.size).toBe(12);
  expect(names.get('news:news-0')).toBe('news-0 عنوان');
  expect(store.get(COLLECTIONS.news.storageKey, [])).toEqual([]);
});

it('keeps only authorized names and rejects stale scope, extraneous and duplicate rows', async () => {
  const calls = await setup((collection, ids) => ({
    success: true, scope: collection === 'programs' ? { ...scope, dbId: 'other' } : scope,
    titles: ids.map(id => ({id, title: id})),
  }));
  const signal = new AbortController().signal;
  const names = await store.readWorkspaceTitles(scope.userId, [news[0], program, news[0]], signal);
  expect(calls).toHaveLength(2);
  expect([...names]).toEqual([['news:news-0', news[0].id]]);
  for (const id of ['wrong', news[0].id]) {
    store.stop();
    await setup(() => ({success: true, scope, titles: [{id: news[0].id, title: 'ok'}, {id, title: 'invalid'}]}));
    expect((await store.readWorkspaceTitles(scope.userId, news.slice(0, 2), signal)).size).toBe(0);
  }
});

it('discards all results when the same user signs in again while one group is delayed', async () => {
  let finish!: (x: unknown) => void;
  await setup((collection, ids) => collection === 'news' ? new Promise(resolve => { finish = resolve; }) :
    {success: true, scope, titles: [{id: ids[0], title: 'show'}]});
  const request = store.readWorkspaceTitles(scope.userId, [news[0], program], new AbortController().signal);
  store.stop();
  await store.start(scope.userId);
  finish({success: true, scope, titles: [{id: news[0].id, title: 'old'}]});
  expect((await request).size).toBe(0);
});

it('a stalled programme read cannot hide eleven verified news tabs', async () => {
  vi.useFakeTimers();
  await setup((collection, ids) => collection === 'programs' ? new Promise(() => {}) :
    { success: true, scope, titles: ids.map(id => ({id, title: id})) });
  const resolved = vi.fn();
  void store.readWorkspaceTitles(scope.userId, [...news.slice(0, 11), program], new AbortController().signal).then(resolved);
  await vi.advanceTimersByTimeAsync(6_001);
  expect(resolved).toHaveBeenCalledOnce();
  const names = resolved.mock.calls[0][0];
  expect(names.size).toBe(11);
  expect(names.has('program:show-a')).toBe(false);
});
