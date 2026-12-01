import { workDayMatchesRange, type WorkDateRange } from '../shared/workDateRange';
import { taskAssigneeId } from '../shared/assignedWork';
import type { EditorialTask, TaskStatus, User } from '../types';
import { messageEntryPath, splitMessageFocus } from '../shared/chat';
import { isTaskClosed, normalizeTaskStatus, taskOverdueMs, taskWorkflowOptions, type TaskWorkflowRules } from '../shared/taskWorkflow';
import { stationWorkDay } from '../shared/myWork';
import { addDaysIso } from '../shared/dates';
import { weekDays } from '../shared/planning';
import { onDutyAt, type RosterEntry } from '../shared/roster';
import { isStepOpen, type ProductionCard } from '../shared/productionCards';

/** Board columns, in workflow order. Cancelled tasks sit in their own column, folded by default. */
export const TASK_BOARD_COLUMNS: { status: TaskStatus; label: string; color: string; collapsible?: boolean }[] = [
  { status: 'TODO', label: 'المهام المطلوبة', color: 'border-slate-300' },
  { status: 'IN_PROGRESS', label: 'قيد التنفيذ', color: 'border-blue-400' },
  { status: 'IN_REVIEW', label: 'قيد المراجعة والتدقيق', color: 'border-amber-400' },
  { status: 'BLOCKED', label: 'متوقفة', color: 'border-red-400' },
  { status: 'COMPLETED', label: 'مكتملة ومنجزة', color: 'border-emerald-400' },
  { status: 'CANCELLED', label: 'ملغاة', color: 'border-slate-400', collapsible: true },
];

/** Statuses offered in the filter and the edit form (DONE is the older spelling of COMPLETED). */
export const TASK_STATUS_OPTIONS: { value: TaskStatus; label: string }[] = [
  { value: 'TODO', label: 'مطلوبة' },
  { value: 'IN_PROGRESS', label: 'قيد التنفيذ' },
  { value: 'IN_REVIEW', label: 'قيد المراجعة' },
  { value: 'BLOCKED', label: 'متوقفة' },
  { value: 'COMPLETED', label: 'مكتملة' },
  { value: 'CANCELLED', label: 'ملغاة' },
];

export function taskStatusChoices(
  status: TaskStatus,
  rules: TaskWorkflowRules | undefined,
  canManage: boolean,
  includeCurrent = false,
) {
  const current = normalizeTaskStatus(status);
  const allowed = new Set<TaskStatus>(taskWorkflowOptions(current, rules, canManage));
  if (includeCurrent) allowed.add(current);
  return TASK_STATUS_OPTIONS.filter((option) => allowed.has(option.value));
}

/** Keep one ranked task per visible status represented as the list grows. */
export function taskListPageWithStatuses<T extends Pick<EditorialTask, 'status'>>(ranked: T[], limit: number): T[] {
  if (ranked.length <= limit) return ranked;

  const firstByStatus = new Map<TaskStatus, T>();
  for (const task of ranked) {
    const status = normalizeTaskStatus(task.status);
    if (!firstByStatus.has(status)) firstByStatus.set(status, task);
  }
  if (firstByStatus.size > limit) return ranked.slice(0, limit);

  const visible = new Set(firstByStatus.values());
  for (const task of ranked) {
    if (visible.size >= limit) break;
    visible.add(task);
  }
  return ranked.filter(task => visible.has(task));
}

export function compareWorkCreatedAt(a?: string, b?: string, newest = false): number {
  const left = a ? Date.parse(a) : NaN;
  const right = b ? Date.parse(b) : NaN;
  if (!Number.isFinite(left)) return Number.isFinite(right) ? 1 : 0;
  if (!Number.isFinite(right)) return -1;
  return newest ? right - left : left - right;
}

export const TASK_PERIOD_OPTIONS = [
  { value: 'ALL', label: 'كل المواعيد' },
  { value: 'TODAY', label: 'اليوم' },
  { value: 'WEEK', label: 'هذا الأسبوع' },
  { value: 'MONTH', label: 'هذا الشهر' },
  { value: 'CUSTOM', label: 'فترة مخصصة' },
  { value: 'UNDATED', label: 'بلا موعد' },
] as const;
export type TaskPeriod = typeof TASK_PERIOD_OPTIONS[number]['value'];

export function taskPeriodMatcher(period: TaskPeriod, now: number, timezone?: string, range: WorkDateRange = {}) {
  if (period === 'ALL') return () => true;
  const today = stationWorkDay(new Date(now), timezone);
  const week = period === 'WEEK' ? new Set(weekDays(today)) : undefined;
  return (task: Pick<EditorialTask, 'dueDate' | 'status'>) => {
    const hasDate = !!task.dueDate && Number.isFinite(Date.parse(task.dueDate));
    if (period === 'UNDATED') return !hasDate;
    if (!task.dueDate || !hasDate) return period === 'CUSTOM' && !range.from && !range.to;
    const dueDay = /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate) ? task.dueDate : stationWorkDay(new Date(task.dueDate), timezone);
    if (period === 'CUSTOM') return workDayMatchesRange(dueDay, range);
    const status = normalizeTaskStatus(task.status);
    if (dueDay < today && status !== 'COMPLETED' && status !== 'CANCELLED') return true;
    if (period === 'TODAY') return dueDay === today;
    if (period === 'WEEK') return !!week?.has(dueDay);
    return dueDay.slice(0, 7) === today.slice(0, 7);
  };
}

/** Is the task assigned to this colleague (either spelling of the assignee field)? */
export function isMyTask(task: Pick<EditorialTask, 'assigneeId' | 'assignedToId'>, userId: string): boolean {
  return (taskAssigneeId(task)) === userId;
}

export { canOpenWorkTarget } from './workTargetAccess';

export const RELATED_ENTITY_LABELS: Record<string, string> = {
  NEWS: 'خبر',
  EPISODE: 'حلقة',
  PROGRAM: 'برنامج',
  BULLETIN: 'نشرة',
  BULLETIN_STORY: 'قصة في نشرة',
  MESSAGE: 'رسالة',
  CARD: 'تكليف',
  REQUEST: 'طلب قسم',
  DIARY: 'موعد تغطية',
  BOOKING: 'حجز مورد',
};

/**
 * In-app path of the record a task was created from, or null when it has none we can open.
 * A bulletin story opens its bulletin (the story's own id is not a route), looked up through `bulletinOfStory`.
 */
export function relatedTaskPath(
  task: Pick<EditorialTask, 'relatedEntityType' | 'relatedEntityId'>,
  bulletinOfStory: (storyId: string) => string | undefined = () => undefined,
): string | null {
  const id = task.relatedEntityId;
  if (!id) return null;
  switch (task.relatedEntityType) {
    case 'MESSAGE': {
      const { channel, messageId } = splitMessageFocus(id);
      return messageId ? messageEntryPath(channel, messageId) : null;
    }
    case 'BULLETIN':
      return `/bulletins/${encodeURIComponent(id)}`;
    case 'BULLETIN_STORY': {
      const bulletinId = bulletinOfStory(id);
      return bulletinId ? `/bulletins/${encodeURIComponent(bulletinId)}` : null;
    }
    case 'NEWS':
      return `/news/${encodeURIComponent(id)}`;
    case 'EPISODE':
      return `/episodes/${encodeURIComponent(id)}`;
    case 'PROGRAM':
      return `/programs/${encodeURIComponent(id)}`;
    case 'CARD':
      return `/cards/${encodeURIComponent(id)}`;
    case 'REQUEST':
      return `/requests/${encodeURIComponent(id)}`;
    case 'DIARY':
      return `/diary/${encodeURIComponent(id)}`;
    case 'BOOKING':
      return `/bookings/${encodeURIComponent(id)}`;
    default:
      return null;
  }
}

/**
 * Whether this colleague may move the task between statuses: task managers (tasks.create_assign)
 * move any task, an assignee moves their own (the server applies the same rule).
 */
export function canChangeTaskStatus(task: Pick<EditorialTask, 'assigneeId' | 'assignedToId'>, userId: string, canAssign: boolean): boolean {
  return canAssign || (!!userId && isMyTask(task, userId));
}

export type TaskView = 'LIST' | 'KANBAN' | 'TIMELINE' | 'UNIFIED';
export const TASK_VIEWS: readonly TaskView[] = ['UNIFIED', 'LIST', 'KANBAN', 'TIMELINE'];
export const DEFAULT_TASK_VIEW: TaskView = 'UNIFIED';
const VIEW_KEY = 'madar-tasks-view';

/** The unified inbox is the default; a colleague's own choice is remembered on this device. */
export function savedTaskView(): TaskView {
  try {
    const raw = localStorage.getItem(VIEW_KEY) as TaskView | null;
    return raw && TASK_VIEWS.includes(raw) ? raw : DEFAULT_TASK_VIEW;
  } catch {
    return DEFAULT_TASK_VIEW;
  }
}

export function saveTaskView(view: TaskView): void {
  try {
    localStorage.setItem(VIEW_KEY, view);
  } catch {
    // Storage blocked: the choice lasts for this visit.
  }
}

export type TimelineBucketId = 'OVERDUE' | 'TODAY' | 'TOMORROW' | 'THIS_WEEK' | 'LATER';

export const TIMELINE_BUCKETS: readonly { id: TimelineBucketId; label: string; accent: string }[] = [
  { id: 'OVERDUE', label: 'متأخرة', accent: 'border-rose-300 bg-rose-50/60 text-rose-900' },
  { id: 'TODAY', label: 'اليوم', accent: 'border-blue-300 bg-blue-50/60 text-blue-900' },
  { id: 'TOMORROW', label: 'غداً', accent: 'border-amber-300 bg-amber-50/60 text-amber-900' },
  { id: 'THIS_WEEK', label: 'هذا الأسبوع', accent: 'border-emerald-300 bg-emerald-50/60 text-emerald-900' },
  { id: 'LATER', label: 'لاحقاً / بدون موعد', accent: 'border-slate-300 bg-slate-50/80 text-slate-800' },
];

const TIMELINE_PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, URGENT: 0, HIGH: 1, NORMAL: 2, MEDIUM: 2, LOW: 3 };

/** Groups tasks into shift-planning timeline buckets (متأخرة، اليوم، غداً، هذا الأسبوع، لاحقاً / بدون موعد). */
export function bucketTasksForTimeline<T extends Pick<EditorialTask, 'dueDate' | 'status' | 'priority'>>(
  tasks: T[],
  now: number,
  timezone?: string,
): { id: TimelineBucketId; label: string; accent: string; tasks: T[] }[] {
  const today = stationWorkDay(new Date(now), timezone);
  const tomorrow = addDaysIso(today, 1);
  const thisWeek = new Set(weekDays(today));
  const grouped = new Map<TimelineBucketId, T[]>(TIMELINE_BUCKETS.map((b) => [b.id, []]));

  for (const task of tasks) {
    const status = normalizeTaskStatus(task.status);
    const closed = isTaskClosed(status);
    const parsed = task.dueDate ? Date.parse(task.dueDate) : NaN;
    if (!task.dueDate || !Number.isFinite(parsed)) {
      grouped.get('LATER')!.push(task);
      continue;
    }
    const dueDay = /^\d{4}-\d{2}-\d{2}$/.test(task.dueDate)
      ? task.dueDate
      : stationWorkDay(new Date(parsed), timezone);
    if (!closed && (dueDay < today || taskOverdueMs(task, now) > 0)) {
      grouped.get('OVERDUE')!.push(task);
    } else if (dueDay === today) {
      grouped.get('TODAY')!.push(task);
    } else if (dueDay === tomorrow) {
      grouped.get('TOMORROW')!.push(task);
    } else if (dueDay > tomorrow && thisWeek.has(dueDay)) {
      grouped.get('THIS_WEEK')!.push(task);
    } else {
      grouped.get('LATER')!.push(task);
    }
  }

  const dueTs = (t: Pick<EditorialTask, 'dueDate'>) => {
    const v = t.dueDate ? Date.parse(t.dueDate) : NaN;
    return Number.isFinite(v) ? v : Infinity;
  };
  const sortBucket = (a: T, b: T) => {
    const prA = TIMELINE_PRIORITY_RANK[a.priority as string] ?? 2;
    const prB = TIMELINE_PRIORITY_RANK[b.priority as string] ?? 2;
    if (prA !== prB) return prA - prB;
    const tA = dueTs(a);
    const tB = dueTs(b);
    return tA === tB ? 0 : tA < tB ? -1 : 1;
  };

  return TIMELINE_BUCKETS.map((b) => ({
    ...b,
    tasks: grouped.get(b.id)!.sort(sortBucket),
  }));
}

export interface AssigneeLoadInfo {
  onDuty: boolean;
  rostered?: boolean;
  openTasks: number;
  openCardSteps: number;
  totalOpen: number;
}

/** Computes each colleague's current on-duty status and open work count (open tasks + open card steps). */
export function buildAssigneeLoadMap(
  tasks: (Pick<EditorialTask, 'assigneeId' | 'assignedToId' | 'status'> & { deletedAt?: string | null })[],
  cards: Pick<ProductionCard, 'status' | 'deletedAt' | 'steps'>[],
  roster: RosterEntry[],
  now: number,
  zone?: string,
  scheduledUserIds?: ReadonlySet<string>,
): Map<string, AssigneeLoadInfo> {
  const onDutyIds = new Set(onDutyAt(roster, now, undefined, zone).map((e) => e.userId));
  const openTasksByUser = new Map<string, number>();
  const openStepsByUser = new Map<string, number>();
  const enrolled = new Set([...roster.map(entry => entry.userId), ...(scheduledUserIds ?? [])]);
  const seen = new Set<string>(enrolled);

  for (const task of tasks) {
    if (task.deletedAt) continue;
    const status = normalizeTaskStatus(task.status);
    if (isTaskClosed(status)) continue;
    const uid = taskAssigneeId(task);
    if (!uid) continue;
    seen.add(uid);
    openTasksByUser.set(uid, (openTasksByUser.get(uid) || 0) + 1);
  }

  for (const card of cards) {
    if (card.deletedAt || card.status !== 'OPEN') continue;
    for (const step of card.steps || []) {
      if (!isStepOpen(step) || !step.assigneeId) continue;
      seen.add(step.assigneeId);
      openStepsByUser.set(step.assigneeId, (openStepsByUser.get(step.assigneeId) || 0) + 1);
    }
  }

  const result = new Map<string, AssigneeLoadInfo>();
  for (const uid of seen) {
    const openTasks = openTasksByUser.get(uid) || 0;
    const openCardSteps = openStepsByUser.get(uid) || 0;
    result.set(uid, {
      onDuty: onDutyIds.has(uid),
      rostered: enrolled.has(uid),
      openTasks,
      openCardSteps,
      totalOpen: openTasks + openCardSteps,
    });
  }
  return result;
}

/** Formats an assignee picker option with job title, on-duty badge, and current open load. */
export function formatAssigneeOptionLabel(
  user: Pick<User, 'id' | 'fullName' | 'jobTitle'>,
  load?: AssigneeLoadInfo,
): string {
  const base = user.jobTitle ? `${user.fullName} — ${user.jobTitle}` : user.fullName;
  const parts = [base];
  parts.push(load?.onDuty ? 'على الدوام' : load?.rostered ? 'خارج الدوام' : 'الدوام غير محدد');
  const open = load?.totalOpen ?? 0;
  parts.push(open > 0 ? `${open} قيد العمل` : 'بلا عمل مفتوح');
  return parts.join(' · ');
}

