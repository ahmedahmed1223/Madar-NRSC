import React from 'react';
import { compareWorkCreatedAt, TASK_STATUS_OPTIONS } from '../../services/taskBoard';
import { taskCategoryById, type TaskCategoryColor, type TaskCategoryDef } from '../../shared/taskCustomization';
import { taskDurationLabel, taskOverdueLabel, taskOverdueMs, taskTiming } from '../../shared/taskWorkflow';
import type { EditorialTask } from '../../types';

export const CATEGORY_BADGE_CLASS: Record<TaskCategoryColor, string> = {
  blue: 'bg-blue-50 text-blue-700 border-blue-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  violet: 'bg-violet-50 text-violet-700 border-violet-200',
  sky: 'bg-sky-50 text-sky-700 border-sky-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
};

export const OverdueBadge: React.FC<{ task: EditorialTask; now: number }> = ({ task, now }) => {
  const duration = taskOverdueLabel(taskOverdueMs(task, now));
  if (!duration) return null;
  return (
    <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-2xs font-bold whitespace-nowrap">
      متأخرة منذ {duration}
    </span>
  );
};

export function TaskExecution({ task, now }: { task: EditorialTask; now: number }) {
  const { activeSeconds, elapsedSeconds } = taskTiming(task, now);
  if (elapsedSeconds === null) return null;
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-slate-600">
      <span>مدة التنفيذ {taskDurationLabel(activeSeconds)}</span>
      <span>المدة الكلية {taskDurationLabel(elapsedSeconds)}</span>
    </div>
  );
}

export const TaskCategoryBadge: React.FC<{ categories: TaskCategoryDef[]; categoryId?: string }> = ({
  categories,
  categoryId,
}) => {
  const cat = taskCategoryById(categories, categoryId);
  if (!cat) return null;
  return (
    <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-2xs font-bold ${CATEGORY_BADGE_CLASS[cat.color]}`}>
      {cat.name}
    </span>
  );
};

/** One priority vocabulary on the board and in the list: urgent in red, high in amber. */
export const priorityVariant = (p?: string) => (p === 'URGENT' || p === 'CRITICAL' ? 'danger' : p === 'HIGH' ? 'warning' : 'default');

export const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, URGENT: 0, HIGH: 1, NORMAL: 2, MEDIUM: 2, LOW: 3 };
export const BLOCKED_REASON_LIMIT = 500;
export const INITIAL_STATUS_OPTIONS = TASK_STATUS_OPTIONS.filter(option => option.value === 'TODO' || option.value === 'IN_PROGRESS');

export const dueTime = (t: { dueDate?: string }) => {
  const deadline = Date.parse(t.dueDate || '');
  return Number.isFinite(deadline) ? deadline : Infinity;
};

export const cmp = (x: number, y: number) => (x === y ? 0 : x < y ? -1 : 1);

/** Board order: urgent first, then soonest due (no due date last); for finished tasks the latest first. */
export function compareForBoard(a: EditorialTask, b: EditorialTask, finished: boolean) {
  if (finished) return cmp(Number.isFinite(dueTime(b)) ? dueTime(b) : 0, Number.isFinite(dueTime(a)) ? dueTime(a) : 0);
  return cmp(PRIORITY_RANK[a.priority as string] ?? 2, PRIORITY_RANK[b.priority as string] ?? 2) || cmp(dueTime(a), dueTime(b));
}

export const TASK_SORT_OPTIONS = [
  { value: 'FOLLOW_UP', label: 'ترتيب المتابعة' },
  { value: 'NEWEST', label: 'الأحدث أولًا' },
  { value: 'OLDEST', label: 'الأقدم أولًا' },
  { value: 'DUE', label: 'أقرب موعد تسليم' },
  { value: 'PRIORITY', label: 'الأولوية الأعلى' },
  { value: 'TITLE', label: 'العنوان أبجديًا' },
] as const;

export type TaskSort = (typeof TASK_SORT_OPTIONS)[number]['value'];

export function explicitTaskOrder(sort: TaskSort, a: EditorialTask, b: EditorialTask): number {
  if (sort === 'NEWEST' || sort === 'OLDEST') return compareWorkCreatedAt(a.createdAt, b.createdAt, sort === 'NEWEST');
  if (sort === 'DUE') return cmp(dueTime(a), dueTime(b));
  if (sort === 'PRIORITY') return cmp(PRIORITY_RANK[a.priority] ?? 2, PRIORITY_RANK[b.priority] ?? 2);
  if (sort === 'TITLE') return a.title.localeCompare(b.title, 'ar');
  return 0;
}
