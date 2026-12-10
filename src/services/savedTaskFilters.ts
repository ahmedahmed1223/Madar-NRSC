import type { NewsPriority } from '../types';
import { newId } from '../shared/ids';
import { TASK_PERIOD_OPTIONS, TASK_STATUS_OPTIONS, TASK_VIEWS, type TaskPeriod, type TaskView } from './taskBoard';
import type { TaskSort } from '../components/tasks/taskUiHelpers';

export const TASK_OPTIONAL_LIST_COLUMNS = ['assignee', 'due'] as const;
export type TaskOptionalListColumn = (typeof TASK_OPTIONAL_LIST_COLUMNS)[number];
export const TASK_LIST_DENSITIES = ['standard', 'compact'] as const;
export type TaskListDensity = (typeof TASK_LIST_DENSITIES)[number];

function validTaskColumns(value: unknown): value is TaskOptionalListColumn[] {
  return Array.isArray(value) && value.length <= TASK_OPTIONAL_LIST_COLUMNS.length
    && value.every(column => TASK_OPTIONAL_LIST_COLUMNS.some(allowed => allowed === column))
    && new Set(value).size === value.length;
}

export interface SavedTaskFilterDefinition {
  selectedStatus: string;
  priorityFilter: 'ALL' | NewsPriority;
  categoryFilter: string;
  period: TaskPeriod;
  from?: string;
  to?: string;
  overdueOnly: boolean;
  mineOnly: boolean;
  searchQuery?: string;
  sort?: TaskSort;
  assigneeFilter?: string;
  taskView?: Exclude<TaskView, 'UNIFIED'>;
  pageSize?: '25' | '50';
  /** Optional list columns; a legacy preset leaves the current layout as-is. */
  columns?: TaskOptionalListColumn[];
  density?: TaskListDensity;
}

export interface SavedTaskFilterView {
  id: string;
  name: string;
  definition: SavedTaskFilterDefinition;
  createdAt: string;
  isDefault?: boolean;
}

export const MAX_SAVED_TASK_FILTERS = 20;
const MAX_NAME_LEN = 60;

export function savedTaskFiltersKey(userId: string): string {
  return `madar-saved-task-filters:${userId}`;
}

export function isValidSavedTaskFilterDefinition(value: unknown): value is SavedTaskFilterDefinition {
  if (!value || typeof value !== 'object') return false;
  const d = value as Record<string, unknown>;
  return (
    (d.selectedStatus === 'ALL' || TASK_STATUS_OPTIONS.some(option => option.value === d.selectedStatus)) &&
    ['ALL', 'URGENT', 'HIGH', 'NORMAL', 'LOW'].some(priority => priority === d.priorityFilter) &&
    typeof d.categoryFilter === 'string' &&
    TASK_PERIOD_OPTIONS.some(option => option.value === d.period) &&
    (d.from === undefined || typeof d.from === 'string') &&
    (d.to === undefined || typeof d.to === 'string') &&
    typeof d.overdueOnly === 'boolean' &&
    typeof d.mineOnly === 'boolean' &&
    (d.searchQuery === undefined || (typeof d.searchQuery === 'string' && d.searchQuery.length <= 160)) &&
    (d.sort === undefined || ['FOLLOW_UP', 'NEWEST', 'OLDEST', 'DUE', 'PRIORITY', 'TITLE'].some(sort => sort === d.sort)) &&
    (d.assigneeFilter === undefined || typeof d.assigneeFilter === 'string') &&
    (d.taskView === undefined || (d.taskView !== 'UNIFIED' && TASK_VIEWS.includes(d.taskView as TaskView))) &&
    (d.pageSize === undefined || d.pageSize === '25' || d.pageSize === '50') &&
    (d.columns === undefined || validTaskColumns(d.columns)) &&
    (d.density === undefined || TASK_LIST_DENSITIES.some(density => density === d.density))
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
        isValidSavedTaskFilterDefinition(item.definition),
      )
      .slice(0, MAX_SAVED_TASK_FILTERS);
  } catch {
    return [];
  }
}

export function readDefaultSavedTaskFilter(userId: string, storage?: Pick<Storage, 'getItem'>) {
  return loadSavedTaskFilters(userId, storage).find(view => view.isDefault === true);
}

export function withDefaultSavedTaskFilter(views: SavedTaskFilterView[], id: string): SavedTaskFilterView[] {
  const target = views.find(view => view.id === id);
  if (!target) return views;
  return views.map(view => ({ ...view, isDefault: view.id === id && target.isDefault !== true }));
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
    definition: {
      ...definition,
      ...(definition.columns !== undefined && { columns: [...definition.columns] }),
    },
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
    a.mineOnly === b.mineOnly &&
    (a.searchQuery ?? '') === (b.searchQuery ?? '') &&
    (a.sort ?? 'FOLLOW_UP') === (b.sort ?? 'FOLLOW_UP') &&
    (a.assigneeFilter ?? 'ALL') === (b.assigneeFilter ?? 'ALL') &&
    (a.taskView ?? 'LIST') === (b.taskView ?? 'LIST') &&
    (a.pageSize ?? '25') === (b.pageSize ?? '25') &&
    (a.density ?? 'standard') === (b.density ?? 'standard') &&
    TASK_OPTIONAL_LIST_COLUMNS.every(column =>
      (a.columns?.includes(column) ?? true) === (b.columns?.includes(column) ?? true))
  );
}
