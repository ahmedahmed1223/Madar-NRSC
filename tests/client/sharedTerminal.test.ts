import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DataStore, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS, type SyncOp } from '../../src/shared/collections';
import {
  clearTerminalSession, hasTerminalDrafts, selectTerminalAccount, setSharedTerminal, sharedTerminalEnabled,
  workspaceDraftStorage, workspaceSessionStorage,
} from '../../src/services/sharedTerminal';

const persistent = new Map<string, string>();
const open = vi.fn(() => { throw new Error('unexpected persistent database access'); });
beforeEach(() => {
  persistent.clear();
  open.mockClear();
  vi.stubGlobal('indexedDB', { open });
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => persistent.get(key) ?? null,
    setItem: (key: string, value: string) => persistent.set(key, value),
    removeItem: (key: string) => persistent.delete(key),
  });
  vi.stubGlobal('window', {});
  expect(setSharedTerminal(true)).toBe(true);
});
afterEach(() => {
  clearTerminalSession();
  setSharedTerminal(false);
  vi.unstubAllGlobals();
});

it('keeps work isolated through a forced re-login and clears only the confirmed account on explicit logout', () => {
  persistent.set('draft', 'previous private copy');
  selectTerminalAccount('editor', 'db');
  workspaceDraftStorage().setItem('draft', 'news');
  workspaceSessionStorage().setItem('receipt', 'id');
  expect(hasTerminalDrafts()).toBe(true);
  selectTerminalAccount('other', 'db');
  expect(hasTerminalDrafts()).toBe(false);
  expect(workspaceSessionStorage().getItem('receipt')).toBeNull();
  clearTerminalSession();
  selectTerminalAccount('editor', 'db2');
  expect(workspaceDraftStorage().getItem('draft')).toBeNull();
  selectTerminalAccount('editor', 'db');
  expect(workspaceDraftStorage().getItem('draft')).toBe('news');
  expect(workspaceSessionStorage().getItem('receipt')).toBe('id');
  clearTerminalSession();
  selectTerminalAccount('editor', 'db');
  expect(hasTerminalDrafts()).toBe(false);
  expect(workspaceSessionStorage().getItem('receipt')).toBeNull();
  setSharedTerminal(false);
  expect(workspaceDraftStorage().getItem('draft')).toBe('previous private copy');
});

it('does not claim to have changed the preference when storage is blocked', () => {
  vi.stubGlobal('localStorage', { removeItem: () => { throw new Error('unavailable'); } });
  expect(setSharedTerminal(false)).toBe(false);
  expect(sharedTerminalEnabled()).toBe(true);
});

it('retries the unconfirmed edit once without touching IndexedDB, old queues, journals or other accounts', async () => {
  const legacy = 'nrcs_pending_sync_v3';
  persistent.set(legacy, 'untouched');
  let online = false;
  const calls: { ops: SyncOp[]; syncScope: unknown }[] = [];
  const store = new DataStore((async (url: string, init: { json: typeof calls[number] }) => {
    if (url === '/api/v1/data') return { rev: 1, dbId: 'test-db', collections: { guests: [] } };
    if (url !== '/api/v1/data/sync') throw new Error('Unexpected request');
    calls.push(init.json);
    return { rev: 2, dbId: 'test-db', results: init.json.ops.map(op => ({ ok: true, row: { ...op, v: 1, p: 0 } })) };
  }) as Transport, false, { connectivity: { isOnline: () => online, subscribe: () => () => {} } });
  const key = COLLECTIONS.guests.storageKey;
  const guest = { id: 'guest-one', fullName: 'اختبار' };
  try {
    await store.start('alice');
    store.set(key, [guest]);
    const result = await store.awaitWrite('guests', guest.id);
    expect(result.pending).toBe(true);
    expect(result.message).toContain('هذه الصفحة فقط');
    expect(result.queued).not.toBe(true);
    expect(store.pendingCount()).toBe(1);
    store.stop();
    await store.start('bob');
    expect(store.get(key, [])).toEqual([]);
    expect(store.pendingCount()).toBe(0);
    store.stop();
    await store.start('alice');
    expect(store.get(key, [])).toEqual([guest]);
    online = true;
    await Promise.all([store.flush({ force: true }), store.flush({ force: true })]);
    expect(calls).toHaveLength(1);
    expect(calls[0].syncScope).toEqual({ userId: 'alice', dbId: 'test-db' });
    expect(store.pendingCount()).toBe(0);
    expect(open).not.toHaveBeenCalled();
    expect(persistent.get(legacy)).toBe('untouched');
    expect([...persistent.values()]).toEqual(['true', 'untouched']);
  } finally { store.stop(); }
});
