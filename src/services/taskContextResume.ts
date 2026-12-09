import type { EditorialTask } from '../types';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { TaskSort } from '../components/tasks/taskUiHelpers';
import { TASK_VIEWS, type TaskView } from './taskBoard';

export type TaskContextReference = { id: string; view: TaskView; sort: TaskSort; split: boolean };

export function taskContextKey(userId: string, dbId: string | null, stationId?: string): string | null {
  return userId && dbId ? 'madar:tasks:resume:v1:' + JSON.stringify([userId, dbId, stationId ?? null]) : null;
}
const parseTaskContext = (item: any, sorts: readonly TaskSort[]): TaskContextReference | null => {
  if (!item || typeof item.id !== 'string' || !ENTITY_ID_PATTERN.test(item.id) ||
      !TASK_VIEWS.includes(item.view) || !sorts.includes(item.sort) || typeof item.split !== 'boolean') return null;
  return { id: item.id, view: item.view, sort: item.sort, split: item.split };
};
export function readTaskContext(key: string | null, sorts: readonly TaskSort[]): TaskContextReference | null {
  try { return key ? parseTaskContext(JSON.parse(localStorage.getItem(key) ?? 'null'), sorts) : null; }
  catch { return null; }
}

export const MAX_PINNED_TASK_TABS = 6;
export const pinnedTaskContextKey = (key: string) => key + ':pinned';
export function readPinnedTaskContexts(key: string | null, sorts: readonly TaskSort[]): TaskContextReference[] {
  if (!key) return [];
  try {
    const value = JSON.parse(localStorage.getItem(pinnedTaskContextKey(key)) ?? 'null');
    if (!Array.isArray(value)) return [];
    const distinct = new Map<string, TaskContextReference>();
    for (const item of value.slice(0, MAX_PINNED_TASK_TABS)) {
      const parsed = parseTaskContext(item, sorts);
      if (parsed && !distinct.has(parsed.id)) distinct.set(parsed.id, parsed);
    }
    return [...distinct.values()];
  } catch { return []; }
}
export function setPinnedTaskContext(key: string | null, sorts: readonly TaskSort[], action: TaskContextReference | string): boolean {
  if (!key) return false;
  const tabs = readPinnedTaskContexts(key, sorts);
  if (typeof action === 'string') {
    const index = tabs.findIndex(tab => tab.id === action);
    if (index < 0) return true;
    tabs.splice(index, 1);
  } else {
    const parsed = parseTaskContext(action, sorts);
    if (!parsed) return false;
    const index = tabs.findIndex(tab => tab.id === parsed.id);
    if (index >= 0) tabs[index] = parsed;
    else if (tabs.length < MAX_PINNED_TASK_TABS) tabs.push(parsed);
    else return false;
  }
  try {
    if (tabs.length) localStorage.setItem(pinnedTaskContextKey(key), JSON.stringify(tabs));
    else localStorage.removeItem(pinnedTaskContextKey(key));
    return true;
  } catch { return false; }
}

export function storeTaskContext(key: string | null, ref: TaskContextReference | null): void {
  if (!key) return;
  try {
    if (!ref) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify({ id: ref.id, view: ref.view, sort: ref.sort, split: ref.split }));
  } catch { /* Storage is optional; the current task drawer still works. */ }
}

/** Only display an authorized snapshot; object insertion order is not a data difference. */
export function sameTaskSnapshot(left: EditorialTask, right: EditorialTask): boolean {
  const ordered = (_key: string, value: unknown) => {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
    const record = value as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map(key => [key, record[key]]));
  };
  return JSON.stringify(left, ordered) === JSON.stringify(right, ordered);
}
