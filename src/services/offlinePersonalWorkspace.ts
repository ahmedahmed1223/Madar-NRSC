import { COLLECTIONS, type EntityRow, type SyncOp, type SyncOpResult } from '../shared/collections';
import { preparePersonalTask, type PersonalTask, type PersonalTaskInput } from '../shared/personalTasks';
import { preparePersonalNote, type PersonalNote, type PersonalNoteContent } from '../shared/personalWorkspace';
import { apiFetch } from './http';
import { dataStore } from './dataStore';
import { changeOfflineWorkspaceData, loadOfflineWorkspaceData, type OfflineWorkLogVault } from './offlineWorkLog';

type Collection = 'personalTasks' | 'personalNotes';
type RecordValue = PersonalTask | PersonalNote;
type Pending = {
  token: string;
  operation: SyncOp & { c: Collection; d?: RecordValue };
  refusal?: { message: string; code: string; current?: EntityRow };
};
type Snapshot = {
  userId: string; dbId: string; rev: number; tasks: boolean; roster: boolean; media: boolean;
  collections: Record<Collection, EntityRow[]>;
};
export type OfflinePersonalWorkspace = {
  snapshot?: Snapshot;
  updatedAt?: number;
  pending: Record<string, Pending>;
  receipts?: { id: string; collection: Collection; action: SyncOp['op']; revision: number; at: number }[];
  confirmedNoteDeletes?: [id: string, token: string][];
};
const stateKey = 'personal';
const empty = (): OfflinePersonalWorkspace => ({ pending: {} });
const itemKey = (collection: Collection, id: string) => collection + ':' + id;
const scoped = (row: EntityRow | undefined, userId: string) => row?.d?.ownerId === userId ? row : undefined;

export async function readOfflinePersonalWorkspace(vault: OfflineWorkLogVault) {
  return (await loadOfflineWorkspaceData<OfflinePersonalWorkspace>(vault, stateKey)) ?? empty();
}

function changeState(vault: OfflineWorkLogVault, change: (state: OfflinePersonalWorkspace) => OfflinePersonalWorkspace) {
  return changeOfflineWorkspaceData<OfflinePersonalWorkspace>(vault, stateKey, state => change(state ?? empty()));
}

export function personalWorkspaceRows(state: OfflinePersonalWorkspace, collection: 'personalTasks'): PersonalTask[];
export function personalWorkspaceRows(state: OfflinePersonalWorkspace, collection: 'personalNotes'): PersonalNote[];
export function personalWorkspaceRows(state: OfflinePersonalWorkspace, collection: Collection): RecordValue[] {
  const rows = new Map<string, RecordValue>(state.snapshot?.collections[collection].map(row => [row.id, row.d]));
  for (const { operation } of Object.values(state.pending)) {
    if (operation.c !== collection) continue;
    if (operation.op === 'delete') rows.delete(operation.id);
    else if (operation.d) rows.set(operation.id, operation.d);
  }
  return [...rows.values()];
}

type Edit = { collection: 'personalTasks'; id: string; input: PersonalTaskInput }
  | { collection: 'personalNotes'; id: string; input: PersonalNoteContent }
  | { collection: Collection; id: string; input?: undefined };

export function writeOfflinePersonal(vault: OfflineWorkLogVault, stateSeen: OfflinePersonalWorkspace, edit: Edit) {
  const { collection, id, input } = edit;
  const key = itemKey(collection, id);
  return changeState(vault, state => {
    if (!state.snapshot || (collection === 'personalTasks' && !state.snapshot.tasks)) {
      throw new Error('جهّز هذه البيانات أثناء الاتصال قبل تعديلها على الجهاز.');
    }
    const pending = state.pending[key];
    const remote = state.snapshot.collections[collection].find(row => row.id === id);
    if (pending?.refusal) throw new Error('راجع حالة المزامنة لهذا البند قبل تعديله.');
    if (pending?.token !== stateSeen.pending[key]?.token ||
        remote?.v !== stateSeen.snapshot?.collections[collection].find(row => row.id === id)?.v) {
      throw new Error('تغيّر البند منذ فتحه. حدّث القائمة قبل الحفظ.');
    }
    const prior = pending?.operation.d ?? remote?.d;
    const data = input === undefined ? undefined : edit.collection === 'personalTasks'
      ? preparePersonalTask(id, vault.profile.userId, edit.input, prior)
      : preparePersonalNote(id, vault.profile.userId, edit.input, prior);
    const operation: Pending['operation'] = {
      c: collection, id, op: data ? 'upsert' : 'delete', d: data, baseV: pending?.operation.baseV ?? remote?.v,
    };
    return { ...state, pending: { ...state.pending, [key]: { token: crypto.randomUUID(), operation } } };
  });
}

function content(collection: Collection, value: RecordValue | undefined) {
  if (!value) return undefined;
  if (collection === 'personalTasks') {
    const { title, notes, dueAt, reminderAt, completed } = value as PersonalTask;
    return { title, notes, dueAt, reminderAt, completed };
  }
  const { title, body, pinned, archived, labels, checklist } = value as PersonalNote;
  return { title, body, pinned, archived: !!archived, labels: labels ?? [],
    // PostgreSQL JSONB may reorder object keys; compare the note, not its encoding.
    checklist: (checklist ?? []).map(({ id, text, checked }) => ({ id, text, checked })),
  };
}

export function resolveOfflinePersonal(vault: OfflineWorkLogVault, key: string, token: string, choice: 'server' | 'local' | 'copy') {
  return changeState(vault, state => {
    const entry = state.pending[key];
    if (entry?.token !== token || !entry.refusal) throw new Error('تغيّرت نتيجة المزامنة. حدّث القائمة.');
    const pending = { ...state.pending };
    delete pending[key];
    const { operation, refusal } = entry;
    if (choice === 'local') {
      if (refusal.code !== 'CONFLICT' || !refusal.current) throw new Error('تعذّر إعادة تطبيق هذا التغيير.');
      pending[key] = { token: crypto.randomUUID(), operation: { ...operation, baseV: refusal.current.v } };
    }
    if (choice === 'copy' && operation.d && ['CONFLICT', 'NOT_FOUND'].includes(refusal.code)) {
      const id = crypto.randomUUID();
      pending[itemKey(operation.c, id)] = {
        token: crypto.randomUUID(), operation: { ...operation, id, d: { ...operation.d, id }, baseV: undefined },
      };
    }
    return { ...state, pending };
  });
}

function applyRemote(snapshot: Snapshot, collection: Collection, id: string, row?: EntityRow) {
  const rows = snapshot.collections[collection].filter(item => item.id !== id);
  if (row && !row.deleted && !row.d?.deletedAt) rows.push(row);
  return { ...snapshot, collections: { ...snapshot.collections, [collection]: rows } };
}

function receiptMatchesNote(operation: Pending['operation'], row: EntityRow | undefined, userId: string) {
  if (!row || row.c !== 'personalNotes' || row.id !== operation.id) return false;
  if (operation.op === 'delete') return row.deleted === true;
  return row.deleted !== true && !row.d?.deletedAt && row.d?.id === operation.id && row.d?.ownerId === userId &&
    JSON.stringify(content('personalNotes', operation.d)) === JSON.stringify(content('personalNotes', row.d));
}

type SyncOutcome = OfflinePersonalWorkspace & { onlineNotesReady?: boolean };

async function refreshOnlineNotes(
  binding: Pick<Snapshot, 'userId' | 'dbId'>,
  expected: ReadonlyMap<string, string | null>,
  signal: AbortSignal,
): Promise<boolean> {
  const sameWorkspace = () => !signal.aborted && dataStore.workspaceDatabase(binding.userId) === binding.dbId;
  if (!sameWorkspace()) return false;
  const wait = AbortSignal.any([signal, AbortSignal.timeout(4_500)]);
  let expire: () => void = () => {};
  try {
    const timedOut = new Promise<boolean>(resolve => {
      expire = () => resolve(false);
      if (wait.aborted) expire();
      else wait.addEventListener('abort', expire, { once: true });
    });
    const refreshed = await Promise.race([dataStore.pull().then(() => true), timedOut]);
    if (!refreshed || !sameWorkspace() || !dataStore.syncState().online) return false;
    const notes = dataStore.get<PersonalNote[]>(COLLECTIONS.personalNotes.storageKey, []);
    const actual = new Map(notes.filter(note => note.ownerId === binding.userId).map(note => [note.id, note]));
    // A pull can return before an already in-flight pull finishes. An existing
    // ID alone cannot show that the online view has applied an offline edit.
    return [...expected].every(([id, confirmed]) => {
      const note = actual.get(id);
      return confirmed === null ? !note : !!note && JSON.stringify(content('personalNotes', note)) === confirmed;
    });
  } catch {
    // The vault already holds the receipt. A read failure must not requeue the upload.
    return false;
  } finally {
    wait.removeEventListener('abort', expire);
  }
}

async function refreshNoteProjection(
  vault: OfflineWorkLogVault,
  state: OfflinePersonalWorkspace,
  binding: Pick<Snapshot, 'userId' | 'dbId'>,
  expected: Map<string, string | null>,
  signal: AbortSignal,
): Promise<SyncOutcome> {
  const deletes = new Map(state.confirmedNoteDeletes);
  if (deletes.size) {
    // A later authoritative snapshot can supersede a previously confirmed deletion.
    const live = new Map(state.snapshot?.collections.personalNotes.map(row => [row.id, row.d]));
    for (const id of deletes.keys()) {
      const note = live.get(id);
      expected.set(id, note ? JSON.stringify(content('personalNotes', note)) : null);
    }
  }
  const ready = await refreshOnlineNotes(binding, expected, signal);
  if (!ready || !deletes.size) return { ...state, onlineNotesReady: ready };
  const latest = await changeState(vault, current => {
    // Do not clear an expectation from another receipt that landed while pulling.
    const remaining = current.confirmedNoteDeletes?.filter(([id, token]) => deletes.get(id) !== token);
    return { ...current, confirmedNoteDeletes: remaining?.length ? remaining : undefined };
  });
  return { ...latest, onlineNotesReady: !latest.confirmedNoteDeletes?.length };
}

async function runSynchronization(vault: OfflineWorkLogVault, signal: AbortSignal, retryNoteRefresh: boolean): Promise<SyncOutcome> {
  const binding = { userId: vault.profile.userId, dbId: vault.profile.dbId };
  const remote = await apiFetch<Snapshot>('/api/v1/data/personal-workspace', { cache: 'no-store', signal });
  if (remote.userId !== binding.userId || remote.dbId !== binding.dbId) {
    throw new Error('تغيّر الحساب أو قاعدة البيانات. تبقى بياناتك على الجهاز.');
  }
  remote.collections.personalNotes = remote.collections.personalNotes.filter(row => scoped(row, binding.userId));
  remote.collections.personalTasks = remote.collections.personalTasks.filter(row => scoped(row, binding.userId));
  const state = await changeState(vault, current => current.snapshot && current.snapshot.rev > remote.rev
    ? current : { ...current, snapshot: remote, updatedAt: Date.now() });
  const waiting = Object.entries(state.pending).filter(([, entry]) => !entry.refusal).slice(0, 50);
  if (!waiting.length) {
    if (!retryNoteRefresh && !state.confirmedNoteDeletes?.length) return state;
    const expected = new Map(retryNoteRefresh ? (state.snapshot?.collections.personalNotes ?? [])
      .map(row => [row.id, JSON.stringify(content('personalNotes', row.d))] as const) : []);
    return refreshNoteProjection(vault, state, binding, expected, signal);
  }
  const response = await apiFetch<{ results: SyncOpResult[]; dbId: string; rev: number }>('/api/v1/data/sync', {
    method: 'POST', signal, json: { offlineWorkspace: binding, ops: waiting.map(([, entry]) => entry.operation) },
  });
  if (response.dbId !== binding.dbId || !Number.isSafeInteger(response.rev) || response.rev < remote.rev ||
      !Array.isArray(response.results) || response.results.length !== waiting.length ||
      waiting.some(([, { operation }], index) => {
        const result = response.results[index];
        return !result || (result.ok !== true && result.ok !== false) ||
          (operation.c === 'personalNotes' && result.ok && !receiptMatchesNote(operation, result.row, binding.userId));
      })) {
    throw new Error('لم يصل تأكيد صالح من الخادم. تبقى التغييرات في قائمة المزامنة.');
  }
  const confirmedNotes = new Map<string, string | null>();
  const next = await changeState(vault, current => {
    if (!current.snapshot) return current;
    const pending = { ...current.pending };
    let snapshot = current.snapshot;
    const receipts = [...(current.receipts ?? [])];
    const deletes = new Map(current.confirmedNoteDeletes);
    for (const [index, [key, entry]] of waiting.entries()) {
      const latest = pending[key];
      if (!latest) continue;
      const { operation } = entry;
      const result = response.results[index];
      const candidate = result.ok === false ? result.current ?? undefined : result.row;
      const server = candidate?.id === operation.id && candidate.c === operation.c ? scoped(candidate, binding.userId) : undefined;
      const equivalent = operation.c === 'personalNotes'
        ? receiptMatchesNote(operation, server, binding.userId)
        : server && JSON.stringify(content(operation.c, operation.d)) === JSON.stringify(content(operation.c, server.d));
      const confirmed = result.ok === true || (result.code === 'CONFLICT' && operation.op === 'upsert' && equivalent);
      if (confirmed) {
        receipts.unshift({ id: operation.id, collection: operation.c, action: operation.op, revision: response.rev, at: Date.now() });
        if (operation.c === 'personalNotes') {
          if (operation.op === 'delete') deletes.set(operation.id, entry.token);
          else confirmedNotes.set(operation.id, JSON.stringify(content('personalNotes', server?.d)));
        }
        if (latest.token === entry.token) delete pending[key];
        else if (operation.op === 'upsert' && !latest.refusal && server && latest.operation.baseV === operation.baseV) {
          // A newer change made on this device can build on the exact version just acknowledged.
          pending[key] = { ...latest, operation: { ...latest.operation, baseV: server.v } };
        }
        if (snapshot.rev <= response.rev) snapshot = applyRemote(snapshot, operation.c, operation.id, server);
      } else if (result.ok === false && latest.token === entry.token) {
        pending[key] = { ...entry, refusal: { code: result.code, message: result.message, current: server } };
      }
    }
    return { ...current, snapshot: { ...snapshot, rev: Math.max(snapshot.rev, response.rev) }, pending,
      receipts: receipts.slice(0, 50), confirmedNoteDeletes: deletes.size ? [...deletes] : undefined };
  });
  // The encrypted workspace and online Notes are separate projections. Ask the
  // current authenticated store to read canonical changes even if SSE is delayed.
  return confirmedNotes.size || next.confirmedNoteDeletes?.length
    ? refreshNoteProjection(vault, next, binding, confirmedNotes, signal) : next;
}

/** One synchronizer per browser profile when the browser supports cross-tab locks. */
export async function syncOfflinePersonalWorkspace(vault: OfflineWorkLogVault, signal: AbortSignal, retryNoteRefresh = false) {
  const run = () => runSynchronization(vault, signal, retryNoteRefresh);
  return navigator.locks
    ? navigator.locks.request('madar-personal-workspace', { signal }, run)
    : run();
}

export function offlineConflictContents(entry: Pending) {
  const summarize = (value?: RecordValue) => value ? content(entry.operation.c, value) : undefined;
  return { local: summarize(entry.operation.d), server: summarize(entry.refusal?.current?.d) };
}
