import { afterEach, describe, expect, it, vi } from 'vitest';
import { DataStore, type Transport } from '../../src/services/dataStore';
import { COLLECTIONS, type EntityRow, type SyncOp } from '../../src/shared/collections';

const PERSONAL_TASKS_KEY = COLLECTIONS.personalTasks.storageKey;

function createVersionedPrivateServer(initial: EntityRow[] = []) {
  let rev = 1;
  const rows = new Map<string, EntityRow>();
  for (const row of initial) rows.set(row.id, { ...row });
  const receivedOps: SyncOp[] = [];

  const transport: Transport = async <T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> => {
    if (url === '/api/v1/data') {
      return {
        rev,
        dbId: 'db-private-test',
        collections: {
          personalTasks: [...rows.values()],
        },
      } as T;
    }
    if (url.startsWith('/api/v1/data/changes')) {
      return { rev, dbId: 'db-private-test', reset: false, changes: [] } as T;
    }
    if (url === '/api/v1/data/sync') {
      const ops = ((init?.json as { ops?: SyncOp[] })?.ops || []) as SyncOp[];
      const results = ops.map((op) => {
        receivedOps.push(op);
        const current = rows.get(op.id);
        if (op.op === 'delete') {
          if (!current) return { ok: true as const };
          // Mirrors server sync.ts isPrivateRecord delete guard: requires op.baseV === current.v
          if (op.baseV !== current.v) {
            return {
              ok: false as const,
              code: 'CONFLICT' as const,
              message: 'تغيّر السجل؛ راجع النسخة الحالية قبل حذفه',
              current,
            };
          }
          rows.delete(op.id);
          rev += 1;
          return { ok: true as const, row: { ...current, v: current.v + 1, deleted: true } };
        }
        const nextV = current ? current.v + 1 : 1;
        if (current && op.baseV !== current.v) {
          return {
            ok: false as const,
            code: 'CONFLICT' as const,
            message: 'تغيّر السجل',
            current,
          };
        }
        const saved: EntityRow = { c: op.c, id: op.id, v: nextV, p: op.p ?? 0, d: op.d };
        rows.set(op.id, saved);
        rev += 1;
        return { ok: true as const, row: saved };
      });
      return { rev, dbId: 'db-private-test', results } as T;
    }
    throw new Error(`Unexpected request: ${url}`);
  };

  return {
    transport,
    receivedOps,
    rows,
    bumpRemoteVersion(id: string, patch: Record<string, unknown>) {
      const current = rows.get(id);
      if (!current) throw new Error(`Missing row ${id}`);
      const updated: EntityRow = {
        ...current,
        v: current.v + 1,
        d: { ...(current.d as Record<string, unknown>), ...patch },
      };
      rows.set(id, updated);
      rev += 1;
      return updated;
    },
  };
}

describe('DataStore delete baseV preservation', () => {
  it('preserves baseV when creating, completing, and deleting a personal task so deletion succeeds without CONFLICT', async () => {
    const server = createVersionedPrivateServer();
    const store = new DataStore(server.transport, false);
    const conflicts: string[] = [];
    store.subscribe((ev) => {
      if (ev.type === 'sync-error' && ev.code === 'CONFLICT') conflicts.push(ev.message);
    });

    await store.start('usr-6');

    const task = { id: 'pt-1', title: 'مهمة شخصية للاختبار', status: 'OPEN', ownerId: 'usr-6' };
    store.set(PERSONAL_TASKS_KEY, [task]);
    await store.settle();
    expect(server.rows.get('pt-1')?.v).toBe(1);

    // Complete the personal task (server bumps version to 2)
    store.set(PERSONAL_TASKS_KEY, [{ ...task, status: 'DONE', completedAt: '2026-11-28T20:00:00.000Z' }]);
    await store.settle();
    expect(server.rows.get('pt-1')?.v).toBe(2);

    // Delete the completed personal task via DataStore.set([])
    store.set(PERSONAL_TASKS_KEY, []);
    await store.settle();

    const deleteOp = server.receivedOps.find((op) => op.c === 'personalTasks' && op.op === 'delete' && op.id === 'pt-1');
    expect(deleteOp).toBeDefined();
    expect(deleteOp?.baseV).toBe(2);
    expect(conflicts).toEqual([]);
    expect(server.rows.has('pt-1')).toBe(false);
    expect(store.get<any[]>(PERSONAL_TASKS_KEY, [])).toEqual([]);

    store.stop();
  });

  it('still reports CONFLICT when a delete uses a stale baseV after another device edited the record', async () => {
    const server = createVersionedPrivateServer([
      { c: 'personalTasks', id: 'pt-stale', v: 2, p: 0, d: { id: 'pt-stale', title: 'نسخة قديمة', status: 'DONE' } },
    ]);
    const store = new DataStore(server.transport, false);
    const conflicts: string[] = [];
    store.subscribe((ev) => {
      if (ev.type === 'sync-error' && ev.code === 'CONFLICT') conflicts.push(ev.message);
    });

    await store.start('usr-6');

    // Another device updates the same personal task on the server (v -> 3)
    server.bumpRemoteVersion('pt-stale', { title: 'عُدّلت من جهاز آخر' });

    // Local device deletes based on stale v=2
    store.set(PERSONAL_TASKS_KEY, []);
    await store.settle();

    const deleteOp = server.receivedOps.find((op) => op.c === 'personalTasks' && op.op === 'delete' && op.id === 'pt-stale');
    expect(deleteOp?.baseV).toBe(2);
    expect(conflicts).toHaveLength(1);
    expect(server.rows.has('pt-stale')).toBe(true);
    expect(store.get<Array<{ id: string; title: string }>>(PERSONAL_TASKS_KEY, [])).toEqual([
      expect.objectContaining({ id: 'pt-stale', title: 'عُدّلت من جهاز آخر' }),
    ]);

    store.stop();
  });

  it('also preserves baseV when deleting personalNotes so private note deletion succeeds without CONFLICT', async () => {
    const PERSONAL_NOTES_KEY = COLLECTIONS.personalNotes.storageKey;
    let rev = 1;
    const rows = new Map<string, EntityRow>();
    const receivedOps: SyncOp[] = [];
    const transport: Transport = async <T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> => {
      if (url === '/api/v1/data') {
        return { rev, dbId: 'db-notes', collections: { personalNotes: [...rows.values()] } } as T;
      }
      if (url.startsWith('/api/v1/data/changes')) {
        return { rev, dbId: 'db-notes', reset: false, changes: [] } as T;
      }
      if (url === '/api/v1/data/sync') {
        const ops = ((init?.json as { ops?: SyncOp[] })?.ops || []) as SyncOp[];
        const results = ops.map((op) => {
          receivedOps.push(op);
          const current = rows.get(op.id);
          if (op.op === 'delete') {
            if (!current) return { ok: true as const };
            if (op.baseV !== current.v) {
              return { ok: false as const, code: 'CONFLICT' as const, message: 'تغيّر السجل', current };
            }
            rows.delete(op.id);
            rev += 1;
            return { ok: true as const, row: { ...current, v: current.v + 1, deleted: true } };
          }
          const nextV = current ? current.v + 1 : 1;
          const saved: EntityRow = { c: op.c, id: op.id, v: nextV, p: op.p ?? 0, d: op.d };
          rows.set(op.id, saved);
          rev += 1;
          return { ok: true as const, row: saved };
        });
        return { rev, dbId: 'db-notes', results } as T;
      }
      throw new Error(`Unexpected request: ${url}`);
    };

    const store = new DataStore(transport, false);
    const conflicts: string[] = [];
    store.subscribe((ev) => {
      if (ev.type === 'sync-error' && ev.code === 'CONFLICT') conflicts.push(ev.message);
    });
    await store.start('usr-6');

    store.set(PERSONAL_NOTES_KEY, [{ id: 'pn-1', title: 'ملاحظة خاصة', body: 'نص أولي', ownerId: 'usr-6' }]);
    await store.settle();
    store.set(PERSONAL_NOTES_KEY, [{ id: 'pn-1', title: 'ملاحظة خاصة', body: 'نص محدّث', ownerId: 'usr-6' }]);
    await store.settle();
    expect(rows.get('pn-1')?.v).toBe(2);

    store.set(PERSONAL_NOTES_KEY, []);
    await store.settle();

    const deleteOp = receivedOps.find((op) => op.c === 'personalNotes' && op.op === 'delete' && op.id === 'pn-1');
    expect(deleteOp?.baseV).toBe(2);
    expect(conflicts).toEqual([]);
    expect(rows.has('pn-1')).toBe(false);
    store.stop();
  });

  afterEach(() => vi.unstubAllGlobals());

  it('retains baseV for an in-flight delete in persisted PENDING_KEY across page reload', async () => {
    const entries = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
      removeItem: (key: string) => { entries.delete(key); },
    });

    const server = createVersionedPrivateServer([
      { c: 'personalTasks', id: 'pt-inflight', v: 4, p: 0, d: { id: 'pt-inflight', title: 'مهمة قيد الحذف', status: 'DONE', ownerId: 'usr-6' } },
    ]);

    // Hold the first delete sync request open so the delete stays in `inFlight` when the page reloads (`stop()`).
    let syncStarted!: () => void;
    const syncStartedPromise = new Promise<void>((resolve) => { syncStarted = resolve; });
    let releaseBlockedSync!: () => void;
    const blockedSync = new Promise<void>((resolve) => { releaseBlockedSync = resolve; });
    let blockNextDelete = true;

    const firstTransport: Transport = async <T>(url: string, init?: RequestInit & { json?: unknown }): Promise<T> => {
      if (url === '/api/v1/data/sync' && blockNextDelete) {
        blockNextDelete = false;
        syncStarted();
        await blockedSync;
        throw new Error('aborted during reload');
      }
      return server.transport<T>(url, init);
    };

    const storeBeforeReload = new DataStore(firstTransport, false);
    await storeBeforeReload.start('usr-6');

    // Trigger delete and wait until sendBatch moves it from `dirty` into `inFlight`
    storeBeforeReload.set(PERSONAL_TASKS_KEY, []);
    void storeBeforeReload.flush();
    await syncStartedPromise;

    // Simulate page reload while the delete request is still in flight
    storeBeforeReload.stop();
    releaseBlockedSync();

    // Verify persisted PENDING_KEY retained the exact baseV (4)
    const persistedRaw = entries.get('nrcs_pending_sync_v3:usr-6');
    expect(persistedRaw).toBeTruthy();
    const persisted = JSON.parse(persistedRaw!) as { userId: string; ops: SyncOp[] };
    expect(persisted.ops).toEqual([
      expect.objectContaining({ c: 'personalTasks', id: 'pt-inflight', op: 'delete', baseV: 4 }),
    ]);

    // After reload, a fresh DataStore replays the persisted delete with baseV=4 and succeeds without 409 CONFLICT
    const conflicts: string[] = [];
    const storeAfterReload = new DataStore(server.transport, false);
    storeAfterReload.subscribe((ev) => {
      if (ev.type === 'sync-error' && ev.code === 'CONFLICT') conflicts.push(ev.message);
    });
    await storeAfterReload.start('usr-6');
    await storeAfterReload.settle();

    expect(conflicts).toEqual([]);
    expect(server.rows.has('pt-inflight')).toBe(false);
    const replayedDelete = server.receivedOps.find((op) => op.c === 'personalTasks' && op.op === 'delete' && op.id === 'pt-inflight');
    expect(replayedDelete?.baseV).toBe(4);
    storeAfterReload.stop();
  });
});
