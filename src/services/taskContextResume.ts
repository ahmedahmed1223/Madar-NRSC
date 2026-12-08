import type { EditorialTask } from '../types';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { TaskSort } from '../components/tasks/taskUiHelpers';
import { TASK_VIEWS, type TaskView } from './taskBoard';

export type TaskContextReference = { id: string; view: TaskView; sort: TaskSort; split: boolean };

export function taskContextKey(userId: string, dbId: string | null, stationId?: string): string | null {
  return userId && dbId ? 'madar:tasks:resume:v1:' + JSON.stringify([userId, dbId, stationId ?? null]) : null;
}
export function readTaskContext(key: string | null, sorts: readonly TaskSort[]): TaskContextReference | null {
  try {
    if (!key) return null;
    const item = JSON.parse(localStorage.getItem(key) ?? 'null');
    if (!item || typeof item.id !== 'string' || !ENTITY_ID_PATTERN.test(item.id) ||
        !TASK_VIEWS.includes(item.view) || !sorts.includes(item.sort) || typeof item.split !== 'boolean') return null;
    return { id: item.id, view: item.view, sort: item.sort, split: item.split };
  } catch { return null; }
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
