import type { NewsPriority } from '../types';
import { newId } from '../shared/ids';
import type { TaskPeriod } from './taskBoard';

export interface SavedTaskFilterDefinition {
  selectedStatus: string;
  priorityFilter: 'ALL' | NewsPriority;
  categoryFilter: string;
  period: TaskPeriod;
  from?: string;
  to?: string;
  overdueOnly: boolean;
  mineOnly: boolean;
}

export interface SavedTaskFilterView {
  id: string;
  name: string;
  definition: SavedTaskFilterDefinition;
  createdAt: string;
}

export const MAX_SAVED_TASK_FILTERS = 20;
const MAX_NAME_LEN = 60;

export function savedTaskFiltersKey(userId: string): string {
  return `madar-saved-task-filters:${userId}`;
}

function isValidDefinition(value: unknown): value is SavedTaskFilterDefinition {
  if (!value || typeof value !== 'object') return false;
  const d = value as Record<string, unknown>;
  return (
    typeof d.selectedStatus === 'string' &&
    typeof d.priorityFilter === 'string' &&
    typeof d.categoryFilter === 'string' &&
    typeof d.period === 'string' &&
    (d.from === undefined || typeof d.from === 'string') &&
    (d.to === undefined || typeof d.to === 'string') &&
    typeof d.overdueOnly === 'boolean' &&
    typeof d.mineOnly === 'boolean'
  );
}

export function loadSavedTaskFilters(userId: string, storage?: Pick<Storage, 'getItem'>): SavedTaskFilterView[] {
  if (!userId) return [];
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!target) return [];
    const raw = target.getItem(savedTaskFiltersKey(userId));
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is SavedTaskFilterView =>
        !!item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        typeof item.name === 'string' &&
        item.name.trim().length > 0 &&
        isValidDefinition(item.definition),
      )
      .slice(0, MAX_SAVED_TASK_FILTERS);
  } catch {
    return [];
  }
}

export function persistSavedTaskFilters(
  userId: string,
  views: SavedTaskFilterView[],
  storage?: Pick<Storage, 'setItem'>,
): boolean {
  if (!userId) return false;
  try {
    const target = storage ?? (typeof localStorage !== 'undefined' ? localStorage : undefined);
    if (!target) return false;
    target.setItem(savedTaskFiltersKey(userId), JSON.stringify(views.slice(0, MAX_SAVED_TASK_FILTERS)));
    return true;
  } catch {
    return false;
  }
}

export function createSavedTaskFilter(
  name: string,
  definition: SavedTaskFilterDefinition,
): SavedTaskFilterView {
  const trimmed = name.trim().slice(0, MAX_NAME_LEN);
  return {
    id: newId('tfv'),
    name: trimmed,
    definition: { ...definition },
    createdAt: new Date().toISOString(),
  };
}

export function definitionsEqual(a: SavedTaskFilterDefinition, b: SavedTaskFilterDefinition): boolean {
  return (
    a.selectedStatus === b.selectedStatus &&
    a.priorityFilter === b.priorityFilter &&
    a.categoryFilter === b.categoryFilter &&
    a.period === b.period &&
    (a.period !== 'CUSTOM' || ((a.from ?? '') === (b.from ?? '') && (a.to ?? '') === (b.to ?? ''))) &&
    a.overdueOnly === b.overdueOnly &&
    a.mineOnly === b.mineOnly
  );
}
