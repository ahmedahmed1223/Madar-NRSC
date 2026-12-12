import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataStore, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS } from '../../src/shared/collections';
import { createTaskSearchRefresh } from '../../src/hooks/taskSearchRefresh';

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout','clearTimeout'] }); });
afterEach(() => { vi.useRealTimers(); });

function fixture() {
  const state = { pending: 0, online: true, browserOnline: true, retryAt: null as number | null };
  const invalidate = vi.fn();
  const read = vi.fn();
  const scheduler = createTaskSearchRefresh(() => state, invalidate, read);
  return { state, invalidate, read, ...scheduler };
}

it('sends the store sync first and performs one authorized read on its acknowledgement', async () => {
  const messages: string[] = [];
  const query = 'مراجعة الخبر';
  const scope = { userId: 'reporter', dbId: 'room' };
  const transport: Transport = async <T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> => {
    if (url === '/api/v1/data') return { rev:1, dbId:scope.dbId, collections:{tasks:[]} } as T;
    messages.push(url);
    if (url === '/api/v1/data/sync') {
      const {ops} = init?.json as {ops:{d:object; id:string}[]};
      return {rev:2, dbId:scope.dbId, results:[{ok:true,row:{c:'tasks',id:ops[0].id,d:ops[0].d,p:0,v:2}}]} as T;
    }
    if (url === '/api/v1/data/task-launcher-search') {
      expect(init?.json).toEqual({scope,query});
      expect(init?.cache).toBe('no-store');
      return {success:true,scope,query,hits:[]} as T;
    }
    throw new Error('Unexpected request');
  };
  const store = new DataStore(transport,false);
  await store.start(scope.userId);
  const reads: Promise<unknown>[] = [];
  const scheduler = createTaskSearchRefresh(() => store.syncState(), () => {}, () => {
    reads.push(store.searchTasksForLauncher(scope.userId,query,new AbortController().signal));
  });
  const unsubscribe = store.subscribe(scheduler.onEvent);
  try {
    store.set(COLLECTIONS.tasks.storageKey,[{id:'task',title:query,status:'TODO'}]);
    await Promise.resolve();
    expect(messages).toEqual([]);
    await store.flush();
    await Promise.resolve();
    await Promise.all(reads);
    expect(messages).toEqual(['/api/v1/data/sync','/api/v1/data/task-launcher-search']);
    expect(store.pendingCount()).toBe(0);
  } finally {
    scheduler.cancel();
    unsubscribe();
    store.stop();
  }
});

it('invalidates immediately and coalesces revision and row notifications into a single fresh request', async () => {
  const search = fixture();
  search.onEvent({type:'server-revision'});
  expect(search.invalidate).toHaveBeenCalledOnce();
  for (let i=0; i<50; i++) search.onEvent({type:'data-changed',collections:['tasks'],remote:true});
  expect(search.read).not.toHaveBeenCalled();
  await Promise.resolve();
  expect(search.read).toHaveBeenCalledOnce();
  search.onEvent({type:'data-changed',collections:['news'],remote:true});
  await Promise.resolve();
  expect(search.read).toHaveBeenCalledOnce();
  search.onEvent({type:'data-changed',collections:['roles'],remote:true});
  expect(search.invalidate).toHaveBeenCalledTimes(2);
  await Promise.resolve();
  expect(search.read).toHaveBeenCalledTimes(2);
});

it('gives local writes priority, without extending the deadline on repeated edits', async () => {
  const search = fixture();
  search.state.pending = 1;
  search.onEvent({type:'data-changed',collections:['tasks'],remote:false});
  expect(search.invalidate).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(100);
  search.onEvent({type:'server-revision'});
  expect(search.read).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(20);
  expect(search.read).toHaveBeenCalledOnce();
});

it('resumes on confirmation and does not wait on a scheduled retry', async () => {
  const search = fixture();
  search.state.pending = 1;
  search.schedule();
  await Promise.resolve();
  expect(search.read).not.toHaveBeenCalled();
  search.state.pending = 0;
  search.onEvent({type:'sync-status',...search.state});
  search.onEvent({type:'data-changed',collections:['tasks'],remote:true});
  await Promise.resolve();
  expect(search.read).toHaveBeenCalledOnce();
  search.state.pending = 1;
  search.state.retryAt = Date.now()+5000;
  search.schedule();
  await Promise.resolve();
  expect(search.read).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

it('cancels pending work on a storage warning, offline transition or query cleanup', async () => {
  const search = fixture();
  search.state.pending = 1;
  search.schedule();
  search.onEvent({type:'storage-warning',message:'تغيّر الحساب'});
  await vi.advanceTimersByTimeAsync(150);
  expect(search.read).not.toHaveBeenCalled();
  search.schedule();
  search.cancel();
  await vi.advanceTimersByTimeAsync(150);
  expect(search.read).not.toHaveBeenCalled();
  search.schedule();
  search.state.browserOnline = false;
  search.onEvent({type:'sync-status',...search.state});
  await vi.advanceTimersByTimeAsync(150);
  expect(search.read).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});
