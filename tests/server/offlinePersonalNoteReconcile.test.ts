import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import type { OfflinePersonalWorkspace } from '../../src/services/offlinePersonalWorkspace';
import type { OfflineWorkLogVault } from '../../src/services/offlineWorkLog';

const fake = vi.hoisted(() => ({
  state: undefined as OfflinePersonalWorkspace | undefined,
  request: vi.fn(),
  pull: vi.fn(),
  projection: vi.fn(),
  syncState: vi.fn(),
  workspaceDatabase: vi.fn(),
}));
vi.mock('../../src/services/http', () => ({ apiFetch: fake.request, ApiError: class extends Error {} }));
vi.mock('../../src/services/dataStore', () => ({ dataStore: { pull: fake.pull, workspaceDatabase: fake.workspaceDatabase, get: fake.projection, syncState: fake.syncState } }));
vi.mock('../../src/services/offlineWorkLog', () => ({
  loadOfflineWorkspaceData: async () => fake.state,
  changeOfflineWorkspaceData: async (_vault: unknown, _key: unknown, change: (state: typeof fake.state) => OfflinePersonalWorkspace) => {
    fake.state = structuredClone(change(fake.state));
    return fake.state;
  },
}));
import { personalWorkspaceRows, syncOfflinePersonalWorkspace, writeOfflinePersonal } from '../../src/services/offlinePersonalWorkspace';

it('new offline note stays pending after a lost response, then reconciles once and refreshes online My Notes', async () => {
  const { app, db, close } = await createTestServer();
  const owner = await loginAgent(app, 'journalist@akhbar.tv');
  const other = await loginAgent(app, 'editor@akhbar.tv');
  const id = 'offline-new-note-reconnect';
  const initialId = 'offline-reconcile-original';
  const payload = { title: 'ملاحظة جديدة دون اتصال', body: 'نص محلي محفوظ', pinned: false,
    checklist: [{ id: 'one', text: 'بند محلي', checked: true }], labels: ['الميدان'] };
  const get = async () => (await owner.get('/api/v1/data/personal-workspace').expect(200)).body;
  const sync = (body: object | undefined) => owner.post('/api/v1/data/sync').set('X-NRCS-Client', 'web').send(body);
  const signal = new AbortController().signal;
  vi.stubGlobal('navigator', {});
  fake.request.mockReset();
  fake.pull.mockReset();
  fake.workspaceDatabase.mockReset();
  try {
    await sync({ ops: [{ c: 'personalNotes', id: initialId, op: 'upsert', d: { title: 'الملاحظة الأصلية', body: 'الأصل', pinned: true } }] }).expect(200);
    const snapshot = await get();
    const vault = { profile: { userId: snapshot.userId, dbId: snapshot.dbId } } as OfflineWorkLogVault;
    fake.state = { pending: {}, snapshot };
    fake.workspaceDatabase.mockImplementation(actor => actor === snapshot.userId ? snapshot.dbId : null);
    fake.syncState.mockReturnValue({ online: true });
    fake.projection.mockReturnValue([]);
    fake.pull.mockRejectedValueOnce(new TypeError('online notes read temporarily unavailable')).mockResolvedValue(undefined);
    let lost = true;
    fake.request.mockImplementation(async (url: string, options?: { json?: object }) => {
      if (url.endsWith('/personal-workspace')) return get();
      const response = await sync(options?.json).expect(200);
      if (lost) { lost = false; throw new TypeError('connection lost after server commit'); }
      const result = response.body.results[0];
      if (db.engine === 'sqlite' && !result.ok && result.current?.d.checklist?.length) {
        // A native JSONB response can reorder nested object keys on the same saved receipt.
        result.current.d.checklist = result.current.d.checklist.map((entry: { checked: boolean; text: string; id: string }) =>
          ({ checked: entry.checked, text: entry.text, id: entry.id }));
      }
      return response.body;
    });
    const pending = await writeOfflinePersonal(vault, fake.state, { collection: 'personalNotes', id, input: payload });
    expect(personalWorkspaceRows(pending, 'personalNotes').map(note => note.id)).toEqual([initialId, id]);
    expect((await get()).collections.personalNotes.map((row: { id: string }) => row.id)).toEqual([initialId]);
    await expect(syncOfflinePersonalWorkspace(vault, signal)).rejects.toThrow('connection lost');
    expect(fake.state?.pending['personalNotes:' + id]?.operation.d).toMatchObject(payload);
    expect(fake.pull).not.toHaveBeenCalled();
    const retried = await syncOfflinePersonalWorkspace(vault, signal);
    expect(retried.pending).toEqual({});
    expect(retried.onlineNotesReady).toBe(false);
    expect(fake.state?.snapshot?.collections.personalNotes.some(row => row.id === id)).toBe(true);
    const rows = (await get()).collections.personalNotes;
    expect(rows).toHaveLength(2);
    expect(rows.find((row: { id: string }) => row.id === id)).toMatchObject({ v: 1, d: payload });
    expect(rows.find((row: { id: string }) => row.id === initialId)).toMatchObject({ v: 1, d: { body: 'الأصل' } });
    const active = await owner.get('/api/v1/data/changes?since=' + snapshot.rev).expect(200);
    expect(active.body.changes.find((row: { id: string }) => row.id === id)).toMatchObject({ c: 'personalNotes', d: payload });
    const foreign = await other.get('/api/v1/data/changes?since=' + snapshot.rev).expect(200);
    expect(foreign.body.changes.some((row: { id: string }) => row.id === id)).toBe(false);
    expect(fake.pull).toHaveBeenCalledOnce();
    const submitted = fake.request.mock.calls.filter(([path]) => path.endsWith('/sync')).length;
    fake.projection.mockReturnValue(rows.map((row: { d: object }) => row.d));
    const reloadedNotes = await syncOfflinePersonalWorkspace(vault, signal, true);
    expect(reloadedNotes).toMatchObject({ pending: {}, onlineNotesReady: true });
    expect(fake.request.mock.calls.filter(([path]) => path.endsWith('/sync'))).toHaveLength(submitted);
    expect(fake.pull).toHaveBeenCalledTimes(2);
  } finally { vi.unstubAllGlobals(); close(); }
});

it('does not erase a pending note or refresh another workspace on mismatched acknowledgement', async () => {
  const id = 'pending-note-scoped-receipt';
  const snapshot = { userId: 'owner', dbId: 'work-db', rev: 2, tasks: true, roster: true, media: true,
    collections: { personalNotes: [], personalTasks: [] } };
  const vault = { profile: { userId: snapshot.userId, dbId: snapshot.dbId } } as OfflineWorkLogVault;
  fake.state = { pending: {}, snapshot };
  fake.request.mockReset();
  fake.pull.mockReset();
  fake.workspaceDatabase.mockReturnValue('different-db');
  vi.stubGlobal('navigator', {});
  try {
    const note = { title: 'أحتفظ بالمسودة', body: 'نص غير متاح لغير الحساب', pinned: false };
    const queued = await writeOfflinePersonal(vault, fake.state, { collection: 'personalNotes', id, input: note });
    fake.request.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      dbId: snapshot.dbId, rev: 3, results: [{ ok: true, row: {
        c: 'personalNotes', id, v: 1, p: 0, d: { ...note, id, ownerId: 'someone-else' },
      } }],
    });
    await expect(syncOfflinePersonalWorkspace(vault, new AbortController().signal)).rejects.toThrow('تأكيد');
    expect(fake.state?.pending).toEqual(queued.pending);
    expect(fake.pull).not.toHaveBeenCalled();
    fake.request.mockResolvedValueOnce({ ...snapshot, dbId: 'different-db' });
    await expect(syncOfflinePersonalWorkspace(vault, new AbortController().signal)).rejects.toThrow('تغيّر الحساب أو قاعدة البيانات');
    expect(fake.request).toHaveBeenCalledTimes(3);
    expect(fake.state?.pending).toEqual(queued.pending);
  } finally { vi.unstubAllGlobals(); }
});

it('does not report an offline edit visible until My Notes has the confirmed content', async () => {
  const id = 'offline-edit-stale-projection';
  const note = { id, ownerId: 'owner', title: 'ملاحظة', body: 'النص القديم', pinned: false };
  const row = { c: 'personalNotes' as const, id, v: 1, p: 0, d: note };
  const snapshot = { userId: note.ownerId, dbId: 'work-db', rev: 2, tasks: true, roster: false, media: false,
    collections: { personalNotes: [row], personalTasks: [] } };
  const vault = { profile: { userId: snapshot.userId, dbId: snapshot.dbId } } as OfflineWorkLogVault;
  const signal = new AbortController().signal;
  fake.state = { pending: {}, snapshot };
  fake.request.mockReset();
  fake.pull.mockReset().mockResolvedValue(undefined);
  fake.workspaceDatabase.mockReset().mockReturnValue(snapshot.dbId);
  fake.syncState.mockReturnValue({ online: true });
  fake.projection.mockReturnValue([note]);
  vi.stubGlobal('navigator', {});
  try {
    const updated = { ...note, body: 'النص الجديد' };
    const pending = await writeOfflinePersonal(vault, fake.state, { collection: 'personalNotes', id, input: updated });
    const confirmed = { ...row, v: 2, d: pending.pending['personalNotes:' + id].operation.d };
    const nextSnapshot = { ...snapshot, rev: 3, collections: { ...snapshot.collections, personalNotes: [confirmed] } };
    fake.request.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      dbId: snapshot.dbId, rev: nextSnapshot.rev, results: [{ ok: true, row: confirmed }],
    }).mockResolvedValue(nextSnapshot);

    // The online pull may return while a different pull is already in flight.
    // The same note ID still exists, but the online view has not caught up.
    const received = await syncOfflinePersonalWorkspace(vault, signal);
    expect(received.pending).toEqual({});
    expect(received.onlineNotesReady).toBe(false);
    expect((await syncOfflinePersonalWorkspace(vault, signal, true)).onlineNotesReady).toBe(false);

    fake.projection.mockReturnValue([confirmed.d]);
    expect((await syncOfflinePersonalWorkspace(vault, signal, true)).onlineNotesReady).toBe(true);
    expect(fake.request.mock.calls.filter(([path]) => path.endsWith('/sync'))).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); }
});

it('keeps checking a confirmed deletion across retries without replaying the write', async () => {
  const id = 'offline-delete-stale-projection';
  const note = { id, ownerId: 'owner', title: 'ملاحظة محذوفة', body: 'النص القديم', pinned: false };
  const row = { c: 'personalNotes' as const, id, v: 1, p: 0, d: note };
  const snapshot = { userId: note.ownerId, dbId: 'work-db', rev: 2, tasks: true, roster: false, media: false,
    collections: { personalNotes: [row], personalTasks: [] } };
  const vault = { profile: { userId: snapshot.userId, dbId: snapshot.dbId } } as OfflineWorkLogVault;
  const signal = new AbortController().signal;
  fake.state = { pending: {}, snapshot };
  fake.request.mockReset();
  fake.pull.mockReset().mockResolvedValue(undefined);
  fake.workspaceDatabase.mockReset().mockReturnValue(snapshot.dbId);
  fake.syncState.mockReturnValue({ online: true });
  fake.projection.mockReturnValue([note]);
  vi.stubGlobal('navigator', {});
  try {
    await writeOfflinePersonal(vault, fake.state, { collection: 'personalNotes', id });
    const deletedSnapshot = { ...snapshot, rev: 3, collections: { ...snapshot.collections, personalNotes: [] } };
    fake.request.mockResolvedValueOnce(snapshot).mockResolvedValueOnce({
      dbId: snapshot.dbId, rev: deletedSnapshot.rev, results: [{ ok: true, row: { ...row, v: 2, deleted: true, d: null } }],
    }).mockResolvedValue(deletedSnapshot);

    const received = await syncOfflinePersonalWorkspace(vault, signal);
    expect(received).toMatchObject({ pending: {}, onlineNotesReady: false });
    expect((await syncOfflinePersonalWorkspace(vault, signal, true)).onlineNotesReady).toBe(false);
    // A new panel after reopening must discover an outstanding read by itself.
    expect((await syncOfflinePersonalWorkspace(vault, signal)).onlineNotesReady).toBe(false);

    const unrelated = { ...note, id: 'concurrent-unrelated-note', title: 'ملاحظة أخرى' };
    fake.projection.mockReturnValue([unrelated]);
    fake.workspaceDatabase.mockReturnValueOnce(snapshot.dbId).mockReturnValueOnce(null);
    expect((await syncOfflinePersonalWorkspace(vault, signal)).onlineNotesReady).toBe(false);
    // Another tab on a browser without locks records a newer confirmation while we read.
    fake.pull.mockImplementationOnce(async () => {
      if (fake.state) fake.state.confirmedNoteDeletes = [[id, 'newer-receipt-token']];
    });
    expect((await syncOfflinePersonalWorkspace(vault, signal)).onlineNotesReady).toBe(false);
    expect(fake.state?.confirmedNoteDeletes).toEqual([[id, 'newer-receipt-token']]);
    expect((await syncOfflinePersonalWorkspace(vault, signal)).onlineNotesReady).toBe(true);
    expect((await syncOfflinePersonalWorkspace(vault, signal)).onlineNotesReady).toBeUndefined();
    expect(fake.request.mock.calls.filter(([path]) => path.endsWith('/sync'))).toHaveLength(1);
  } finally { vi.unstubAllGlobals(); }
});
