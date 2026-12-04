import type { EntityRow, SyncOp, SyncOpResult } from '../shared/collections';
import { preparePersonalTask, type PersonalTask, type PersonalTaskInput } from '../shared/personalTasks';
import { preparePersonalNote, type PersonalNote, type PersonalNoteContent } from '../shared/personalWorkspace';
import { apiFetch } from './http';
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
  return { title, body, pinned, archived: !!archived, labels: labels ?? [], checklist: checklist ?? [] };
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

async function runSynchronization(vault: OfflineWorkLogVault, signal: AbortSignal) {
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
  if (!waiting.length) return state;
  const response = await apiFetch<{ results: SyncOpResult[]; dbId: string; rev: number }>('/api/v1/data/sync', {
    method: 'POST', signal, json: { offlineWorkspace: binding, ops: waiting.map(([, entry]) => entry.operation) },
  });
  if (response.dbId !== binding.dbId || response.results.length !== waiting.length) {
    throw new Error('لم يصل تأكيد صالح من الخادم. تبقى التغييرات في قائمة المزامنة.');
  }
  return changeState(vault, current => {
    if (!current.snapshot) return current;
    const pending = { ...current.pending };
    let snapshot = current.snapshot;
    for (const [index, [key, entry]] of waiting.entries()) {
      const latest = pending[key];
      if (!latest) continue;
      const { operation } = entry;
      const result = response.results[index];
      const server = result.ok === false ? scoped(result.current ?? undefined, binding.userId) : scoped(result.row, binding.userId);
      const confirmed = result.ok === true || (result.code === 'CONFLICT' && operation.op === 'upsert' && server &&
        JSON.stringify(content(operation.c, operation.d)) === JSON.stringify(content(operation.c, server.d)));
      if (confirmed) {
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
    return { ...current, snapshot: { ...snapshot, rev: Math.max(snapshot.rev, response.rev) }, pending };
  });
}

/** One synchronizer per browser profile when the browser supports cross-tab locks. */
export async function syncOfflinePersonalWorkspace(vault: OfflineWorkLogVault, signal: AbortSignal) {
  const run = () => runSynchronization(vault, signal);
  return navigator.locks
    ? navigator.locks.request('madar-personal-workspace', { signal }, run)
    : run();
}

export function offlineConflictContents(entry: Pending) {
  const summarize = (value?: RecordValue) => value ? content(entry.operation.c, value) : undefined;
  return { local: summarize(entry.operation.d), server: summarize(entry.refusal?.current?.d) };
}
