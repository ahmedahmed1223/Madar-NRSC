import { ShowMore, useIncremental } from '../components/common/ShowMore';
import { appLocale, zoneOptions } from '../shared/dateFormat';
import { priorityLabel, statusLabel } from '../shared/labels';
import { matchesQuery } from '../shared/search';
import { FormPage } from '../components/common/FormPage';
import { useFormDraft } from '../hooks/useFormDraft';
import { apiService } from '../services/api';
import { toLocalInputValue, fromLocalInputValue } from '../shared/dates';
import { RbacService } from '../services/rbacService';
import React, { useEffect, useRef, useState } from 'react';
import { newId } from '../shared/ids';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { Plus, Clock, User as UserIcon, Search, Trash2, Edit2, Link2, Lock, ChevronDown, CheckSquare, X, Paperclip, PanelLeftOpen, CalendarClock, Inbox, ExternalLink } from 'lucide-react';
import { TaskDetailDrawer } from '../components/tasks/TaskDetailDrawer';
import { SavedTaskFilters } from '../components/tasks/SavedTaskFilters';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { takeMessageTask, type MessageTaskOrigin } from '../services/messageWorkspace';
import { buildPromotionDraftFromTask, queueTaskPromotion } from '../services/taskPromotion';
import {
  TASK_BOARD_COLUMNS,
  TASK_PERIOD_OPTIONS,
  TASK_STATUS_OPTIONS,
  TASK_VIEWS,
  RELATED_ENTITY_LABELS,
  bucketTasksForTimeline,
  buildAssigneeLoadMap,
  canChangeTaskStatus,
  canOpenWorkTarget,
  formatAssigneeOptionLabel,
  isMyTask,
  relatedTaskPath,
  taskListPageWithStatuses,
  taskPeriodMatcher,
  taskStatusChoices,
  type TaskPeriod,
  type TaskView,
} from '../services/taskBoard';
import { buildUnifiedWorkItems, type UnifiedWorkSource } from '../services/unifiedWorkInbox';
import { canClaimStep, stepTypesOf } from '../shared/productionCards';
import { EditorialTask, TaskStatus, NewsPriority, User } from '../types';
import { assignedWorkOnly } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import type { WorkReminderOptions } from '../shared/workReminders';
import { WorkReminderFields } from '../components/common/WorkReminderFields';
import { departmentsOf, departmentWorkScope, findDepartmentId } from '../shared/departments';
import { isTaskClosed, normalizeTaskStatus, taskDurationLabel, taskOverdueLabel, taskOverdueMs, taskTiming } from '../shared/taskWorkflow';
import {
  applicableCustomFields,
  customFieldsValueError,
  taskCategoriesOf,
  taskCategoryById,
  taskCustomFieldsOf,
  taskTemplatesOf,
  type TaskCategoryColor,
  type TaskChecklistItem,
  type TaskTemplateDef,
} from '../shared/taskCustomization';
import { dataStore } from '../services/dataStore';
import { useLiveData } from '../hooks/useLiveData';
import { useQueueFilter } from '../hooks/useQueueFilter';

const CATEGORY_BADGE_CLASS: Record<TaskCategoryColor, string> = {
  blue: 'bg-blue-50 text-blue-700 border-blue-200',
  emerald: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  amber: 'bg-amber-50 text-amber-800 border-amber-200',
  violet: 'bg-violet-50 text-violet-700 border-violet-200',
  sky: 'bg-sky-50 text-sky-700 border-sky-200',
  slate: 'bg-slate-100 text-slate-700 border-slate-200',
};

const OverdueBadge: React.FC<{ task: EditorialTask; now: number }> = ({ task, now }) => {
  const duration = taskOverdueLabel(taskOverdueMs(task, now));
  if (!duration) return null;
  return (
    <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-2xs font-bold whitespace-nowrap">
      متأخرة منذ {duration}
    </span>
  );
};

function TaskExecution({ task, now }: { task: EditorialTask; now: number }) {
  const { activeSeconds, elapsedSeconds } = taskTiming(task, now);
  if (elapsedSeconds === null) return null;
  return <div className="flex flex-wrap gap-x-3 gap-y-1 text-xs tabular-nums text-slate-600">
    <span>مدة التنفيذ {taskDurationLabel(activeSeconds)}</span>
    <span>المدة الكلية {taskDurationLabel(elapsedSeconds)}</span>
  </div>;
}
import { Badge } from '../components/common/Badge';
import { SortableItem, SortableList, SortableScope } from '../components/dnd/Sortable';
import { notify } from '../services/notify';

interface TasksViewProps {
  focusId?: string | null;
  onClearFocus?: () => void;
  tasks: EditorialTask[];
  currentUser: User;
  /** Resolves false when the server refused the task (the form then stays open). */
  onSaveTask: (task: Partial<EditorialTask>) => boolean | void | Promise<boolean | void>;
  onDeleteTask: (taskId: string) => void;
  /** Opens an in-app address (e.g. '/bulletins/<id>') for the record a task was created from. */
  onOpenLink?: (path: string) => void;
  openNewRequest?: boolean;
  onOpenNewHandled?: () => void;
}

/** One priority vocabulary on the board and in the list: urgent in red, high in amber. */
const priorityVariant = (p?: string) => (p === 'URGENT' || p === 'CRITICAL' ? 'danger' : p === 'HIGH' ? 'warning' : 'default');

const PRIORITY_RANK: Record<string, number> = { CRITICAL: 0, URGENT: 0, HIGH: 1, NORMAL: 2, MEDIUM: 2, LOW: 3 };
const BLOCKED_REASON_LIMIT = 500;
const INITIAL_STATUS_OPTIONS = TASK_STATUS_OPTIONS.filter(option => option.value === 'TODO' || option.value === 'IN_PROGRESS');
const dueTime = (t: { dueDate?: string }) => {
  const deadline = Date.parse(t.dueDate || '');
  return Number.isFinite(deadline) ? deadline : Infinity;
};

const cmp = (x: number, y: number) => (x === y ? 0 : x < y ? -1 : 1);

/** Board order: urgent first, then soonest due (no due date last); for finished tasks the latest first. */
function compareForBoard(a: EditorialTask, b: EditorialTask, finished: boolean) {
  if (finished) return cmp(Number.isFinite(dueTime(b)) ? dueTime(b) : 0, Number.isFinite(dueTime(a)) ? dueTime(a) : 0);
  return cmp(PRIORITY_RANK[a.priority as string] ?? 2, PRIORITY_RANK[b.priority as string] ?? 2) || cmp(dueTime(a), dueTime(b));
}

export const TasksView: React.FC<TasksViewProps> = ({
  focusId,
  onClearFocus,
  tasks = [],
  currentUser,
  onSaveTask,
  onDeleteTask,
  onOpenLink,
  openNewRequest,
  onOpenNewHandled,
}) => {
  useLiveData(['settings', 'tasks', 'users', 'roster', 'productionCards', 'requests', 'personalTasks'], 60_000);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  const settings = apiService.getSettings();
  const workflow = settings.taskWorkflow;
  const departments = departmentsOf(settings);
  const activeDepartments = departments.filter((d) => !d.archived);
  const categories = taskCategoriesOf(settings);
  const activeCategories = categories.filter((c) => !c.archived);
  const actorDeptId = findDepartmentId(currentUser, departments) || currentUser.departmentId;
  const templates = taskTemplatesOf(settings).filter(
    (tpl) => !tpl.departmentId || !actorDeptId || tpl.departmentId === actorDeptId,
  );
  const customFields = taskCustomFieldsOf(settings);
  const assignedOnly = assignedWorkOnly(permission => RbacService.hasPermission(currentUser, permission));
  const scope = departmentWorkScope(currentUser.id, departments);
  const scopedManager = !assignedOnly && scope.led.length > 0 && currentUser.role !== 'ADMIN' && currentUser.role !== 'SUPER_ADMIN';
  const allUsers = apiService.getUsers();
  const teamIds = scopedManager ? new Set(allUsers.filter(user => scope.departmentFor(user)).map(user => user.id)) : null;
  const eligibility = assignmentScope(currentUser, settings);
  const assignableUsers = allUsers.filter(user => (!teamIds || teamIds.has(user.id)) && !eligibility.errorFor(user));
  const canAssign = scopedManager || RbacService.hasPermission(currentUser, 'tasks.create_assign');
  const canCreateOwn = !canAssign && !assignedOnly && workflow?.allowAssigneeCreateOwn === true && RbacService.hasPermission(currentUser, 'tasks.view');
  const canCreateTask = canAssign || canCreateOwn;
  const canManage = (task: EditorialTask) => {
    if (!teamIds) return canAssign;
    const aid = task.assigneeId || task.assignedToId;
    if (aid) return teamIds.has(aid);
    return !!workflow?.allowSelfClaim && !!task.departmentId && scope.led.some((d) => d.id === task.departmentId);
  };
  const canClaimTask = (task: EditorialTask) =>
    !assignedOnly &&
    workflow?.allowSelfClaim === true &&
    RbacService.hasPermission(currentUser, 'tasks.view') &&
    !(task.assigneeId || task.assignedToId) &&
    (!task.departmentId || task.departmentId === actorDeptId) &&
    (!task.stationId || !currentUser.stationId || task.stationId === currentUser.stationId);
  const [savedTab, setActiveTabState] = useQueueFilter<TaskView>(currentUser.id, 'tasks', 'view', 'LIST', [...TASK_VIEWS]);
  const activeTab = focusId ? 'LIST' : savedTab;
  const setActiveTab = (view: TaskView) => {
    if (focusId) onClearFocus?.();
    setActiveTabState(view);
  };
  const [selectedBulkIds, setSelectedBulkIds] = useState<Set<string>>(() => new Set());
  const [bulkStatus, setBulkStatus] = useState<TaskStatus>('IN_PROGRESS');
  const [bulkPriority, setBulkPriority] = useState<NewsPriority>('HIGH');
  const [bulkAssigneeId, setBulkAssigneeId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [unifiedSourceFilter, setUnifiedSourceFilter] = useState<'ALL' | UnifiedWorkSource>('ALL');
  /** Status buttons and dragging only on tasks this colleague may move (the server refuses the rest). */
  const canMove = (t: EditorialTask) => canChangeTaskStatus(t, currentUser.id, canManage(t));
  const optionsFor = (t: EditorialTask, includeCurrent = false) =>
    taskStatusChoices(t.status, workflow, canManage(t), includeCurrent);
  const [searchQuery, setSearchQuery] = useQueueFilter(currentUser.id, 'tasks', 'query', '');
  const [selectedStatus, setSelectedStatus] = useQueueFilter(currentUser.id, 'tasks', 'status', 'ALL', TASK_STATUS_OPTIONS.map(option => option.value));
  const [priorityFilter, setPriorityFilter] = useQueueFilter<'ALL' | NewsPriority>(currentUser.id, 'tasks', 'priority', 'ALL', ['URGENT', 'HIGH', 'NORMAL', 'LOW']);
  const [categoryFilter, setCategoryFilter] = useQueueFilter(currentUser.id, 'tasks', 'category', 'ALL', categories.map((c) => c.id));
  const [assigneeFilter, setAssigneeFilter] = useQueueFilter(currentUser.id, 'tasks', 'assignee', 'ALL', [...new Set(tasks.map(task => task.assigneeId || task.assignedToId).filter((id): id is string => !!id))]);
  const [overdueOnly, setOverdueOnly] = useQueueFilter(currentUser.id, 'tasks', 'overdueOnly', false);
  const [period, setPeriod] = useQueueFilter<TaskPeriod>(currentUser.id, 'tasks', 'period', () => {
    if (!assignedOnly) return 'ALL';
    const dueToday = taskPeriodMatcher('TODAY', now, settings.defaultTimezone);
    return tasks.some(task => isMyTask(task, currentUser.id) && dueToday(task)) ? 'TODAY' : 'ALL';
  }, TASK_PERIOD_OPTIONS.map(option => option.value));
  // Colleagues who only carry out tasks start on their own; task managers see the whole team.
  const [mineOnly, setMineOnly] = useQueueFilter(currentUser.id, 'tasks', 'mineOnly', !canAssign);
  const [showCancelled, setShowCancelled] = useQueueFilter(currentUser.id, 'tasks', 'showCancelled', false);
  // Each kanban column draws a page at a time: years of finished tasks would otherwise fill the board.
  const [columnLimits, setColumnLimits] = useState<Record<string, number>>({});
  const columnLimit = (status: string) => columnLimits[status] ?? 30;
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingTask, setEditingTask] = useState<EditorialTask | null>(null);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);
  const [messageOrigin, setMessageOrigin] = useState<MessageTaskOrigin | null>(null);
  const selectedTask = selectedTaskId
    ? tasks.find((task) => task.id === selectedTaskId && !(task as EditorialTask & { deletedAt?: string }).deletedAt) ?? null
    : null;
  const focusedTask = focusId && ENTITY_ID_PATTERN.test(focusId) ? tasks.find(task => task.id === focusId && !(task as EditorialTask & { deletedAt?: string }).deletedAt && (!assignedOnly || isMyTask(task, currentUser.id))) : undefined;

  // Form states
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [priority, setPriority] = useState<NewsPriority>('NORMAL');
  const [categoryId, setCategoryId] = useState('');
  const [departmentId, setDepartmentId] = useState('');
  const [dueDate, setDueDate] = useState(toLocalInputValue());
  const [reminderOptions, setReminderOptions] = useState<WorkReminderOptions>();
  const [assigneeId, setAssigneeId] = useState(currentUser.id);
  const [status, setStatus] = useState<TaskStatus>('TODO');
  const [blockedReason, setBlockedReason] = useState('');
  const [deliveryNote, setDeliveryNote] = useState('');
  const [checklist, setChecklist] = useState<TaskChecklistItem[]>([]);
  const [newChecklistText, setNewChecklistText] = useState('');
  const [customFieldValues, setCustomFieldValues] = useState<Record<string, string | number | boolean>>({});
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');
  const newTaskId = useRef<string | null>(null);
  const moving = useRef(new Set<string>());
  const [movingTasks, setMovingTasks] = useState<ReadonlySet<string>>(new Set());
  const draft = useFormDraft(`task:${currentUser.id}:${editingTask?.id || (messageOrigin ? `message:${messageOrigin.channel}:${messageOrigin.messageId}` : 'new')}`, isModalOpen,
    { title, description, priority, categoryId, departmentId, dueDate, assigneeId, status, blockedReason, deliveryNote, checklist, customFieldValues, reminderOptions }, value => {
      setTitle(value.title); setDescription(value.description); setPriority(value.priority);
      setCategoryId(value.categoryId || ''); setDepartmentId(value.departmentId || '');
      setDueDate(value.dueDate); setAssigneeId(value.assigneeId); setStatus(normalizeTaskStatus(value.status));
      setBlockedReason(value.blockedReason || '');
      setDeliveryNote(value.deliveryNote || '');
      setChecklist(Array.isArray(value.checklist) ? value.checklist : []);
      setCustomFieldValues(value.customFieldValues || {});
      setReminderOptions(value.reminderOptions);
    });

  const applyTemplate = (tmpl: TaskTemplateDef) => {
    setTitle(tmpl.title);
    if (tmpl.description) setDescription(tmpl.description);
    if (tmpl.categoryId) setCategoryId(tmpl.categoryId);
    if (tmpl.priority) setPriority(tmpl.priority);
    if (tmpl.dueHours) {
      setDueDate(toLocalInputValue(new Date(Date.now() + tmpl.dueHours * 3600 * 1000)));
    }
    if (tmpl.checklist?.length) {
      setChecklist(tmpl.checklist.map((text) => ({ id: newId('chk'), text, done: false })));
    }
  };

  const handleAddChecklistItem = () => {
    const text = newChecklistText.trim();
    if (!text) return;
    setChecklist((prev) => [...prev, { id: newId('chk'), text, done: false }]);
    setNewChecklistText('');
  };

  const handleSetDeadlinePreset = (hoursToAdd: number) => {
    const target = new Date(Date.now() + hoursToAdd * 3600 * 1000);
    setDueDate(toLocalInputValue(target));
  };

  const handleOpenAdd = () => {
    newTaskId.current = null;
    setSaveError('');
    setEditingTask(null);
    setMessageOrigin(null);
    setTitle('');
    setDescription('');
    setPriority('NORMAL');
    setCategoryId(activeCategories[0]?.id || '');
    setDepartmentId(actorDeptId || '');
    setDueDate(toLocalInputValue(new Date(Date.now() + 86400000)));
    setReminderOptions(undefined);
    setAssigneeId(canCreateOwn ? currentUser.id : (teamIds && !teamIds.has(currentUser.id) ? assignableUsers[0]?.id || '' : currentUser.id));
    setStatus('TODO');
    setBlockedReason('');
    setDeliveryNote('');
    setChecklist([]);
    setNewChecklistText('');
    setCustomFieldValues({});
    setIsModalOpen(true);
  };

  useEffect(() => {
    const origin = takeMessageTask(currentUser.id);
    if (!origin || !canCreateTask) return;
    handleOpenAdd();
    setMessageOrigin(origin);
    setTitle(origin.suggestedTitle);
  }, [currentUser.id, canCreateTask]);

  useEffect(() => {
    if (!openNewRequest) return;
    if (canCreateTask && !isModalOpen) handleOpenAdd();
    onOpenNewHandled?.();
    // Open once per request, using the current form defaults.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNewRequest]);

  const handleOpenEdit = (t: EditorialTask) => {
    setSaveError('');
    setEditingTask(t);
    setMessageOrigin(null);
    setTitle(t.title);
    setDescription(t.description || '');
    setPriority(t.priority);
    setCategoryId(t.categoryId || '');
    setDepartmentId(t.departmentId || '');
    setDueDate(toLocalInputValue(t.dueDate || new Date()));
    setReminderOptions(t.reminderOptions);
    setAssigneeId(t.assigneeId || t.assignedToId || '');
    setStatus(normalizeTaskStatus(t.status) as TaskStatus);
    setBlockedReason(t.blockedReason || '');
    setDeliveryNote(t.deliveryNote || '');
    setChecklist(Array.isArray(t.checklist) ? t.checklist : []);
    setNewChecklistText('');
    setCustomFieldValues(t.customFieldValues || {});
    setIsModalOpen(true);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!title.trim() || saving || !(editingTask ? canManage(editingTask) : canCreateTask)) return;
    const reason = blockedReason.trim();
    const current = editingTask && apiService.getTasks().find(item => item.id === editingTask.id);
    if (editingTask && (!current || normalizeTaskStatus(current.status) !== normalizeTaskStatus(editingTask.status) || current.blockedReason !== editingTask.blockedReason)) {
      setSaveError('تغيّرت حالة المهمة منذ فتحها. افتح نسختها الحالية ثم أعد المحاولة.');
      return;
    }
    if (status === 'BLOCKED' && workflow?.requireBlockedReason && !reason && (normalizeTaskStatus(editingTask?.status) !== 'BLOCKED' || !!editingTask?.blockedReason)) {
      setSaveError('أدخل سبب توقف المهمة.');
      return;
    }
    if (!(editingTask ? optionsFor(editingTask, true) : INITIAL_STATUS_OPTIONS).some(option => option.value === status)) {
      setSaveError('الحالة المختارة غير متاحة لهذه المهمة. اختر حالة من القائمة.');
      return;
    }
    const effectiveAssigneeId = canCreateOwn && !editingTask ? currentUser.id : assigneeId;
    const allowPool = canAssign && workflow?.allowSelfClaim === true;
    const originalAssignee = editingTask?.assigneeId || editingTask?.assignedToId;
    const assignee = effectiveAssigneeId
      ? (effectiveAssigneeId === originalAssignee ? allUsers : assignableUsers).find(u => u.id === effectiveAssigneeId)
      : undefined;
    if (!assignee && !(allowPool && !effectiveAssigneeId)) {
      setSaveError('اختر مسؤولًا نشطًا عن المهمة.');
      return;
    }
    const deadline = fromLocalInputValue(dueDate);
    if (!deadline) { setSaveError('حدد موعد تسليم صالحًا.'); return; }
    const enteringComplete = editingTask && normalizeTaskStatus(editingTask.status) !== status && (status === 'IN_REVIEW' || status === 'COMPLETED');
    const cfError = customFieldsValueError(
      customFields,
      customFieldValues,
      !editingTask ? 'create' : enteringComplete ? 'complete' : 'update',
      categoryId || undefined,
    );
    if (cfError) { setSaveError(cfError); return; }
    setSaving(true);
    setSaveError('');
    try {
    const id = editingTask?.id || newTaskId.current || newId('tsk');
    if (!editingTask) newTaskId.current = id;
    const saved = await onSaveTask({
      id,
      title,
      description,
      priority,
      ...(categoryId ? { categoryId } : { categoryId: undefined }),
      ...(!assignee && departmentId ? { departmentId } : { departmentId: undefined }),
      dueDate: deadline,
      reminderOptions,
      assigneeName: assignee?.fullName,
      status,
      ...(status === 'BLOCKED' && (reason || editingTask?.blockedReason) ? { blockedReason: reason } : {}),
      ...(deliveryNote.trim() ? { deliveryNote: deliveryNote.trim() } : { deliveryNote: undefined }),
      checklist,
      customFieldValues,
      assigneeId: assignee?.id,
      assigneeAvatar: assignee?.avatarUrl,
      ...(editingTask ? {} : { createdById: currentUser.id, createdByName: currentUser.fullName }),
      ...(messageOrigin ? {
        relatedEntityType: 'MESSAGE',
        relatedEntityId: `${messageOrigin.channel}/entry/${messageOrigin.messageId}`,
        relatedEntityTitle: messageOrigin.label,
      } : {}),
    });
    if (saved !== false) { draft.clearDraft(); setIsModalOpen(false); }
    else setSaveError('لم يؤكد الخادم حفظ المهمة. احتفظنا بالبيانات لإعادة المحاولة.');
    } finally { setSaving(false); }
  };

  const handleClaimTask = async (task: EditorialTask) => {
    if (!canClaimTask(task) || moving.current.has(task.id) || dataStore.hasPendingWrite('tasks', task.id)) return;
    moving.current.add(task.id);
    setMovingTasks(new Set(moving.current));
    try {
      const ok = await onSaveTask({
        id: task.id,
        assigneeId: currentUser.id,
        assigneeName: currentUser.fullName,
        assigneeAvatar: currentUser.avatarUrl,
      });
      if (ok !== false) notify({ type: 'success', message: `استلمت المهمة «${task.title}»` });
    } finally {
      moving.current.delete(task.id);
      setMovingTasks(new Set(moving.current));
    }
  };

  const handleToggleChecklistItem = async (task: EditorialTask, itemId: string) => {
    if (!canMove(task) || moving.current.has(task.id) || dataStore.hasPendingWrite('tasks', task.id)) return;
    const nextChecklist = (task.checklist || []).map((item) =>
      item.id === itemId ? { ...item, done: !item.done } : item,
    );
    moving.current.add(task.id);
    setMovingTasks(new Set(moving.current));
    try {
      await onSaveTask({ id: task.id, checklist: nextChecklist });
    } finally {
      moving.current.delete(task.id);
      setMovingTasks(new Set(moving.current));
    }
  };

  const handleQuickStatusChange = async (task: EditorialTask, newStatus: TaskStatus) => {
    const id = task.id;
    if (!canMove(task) || moving.current.has(id) || dataStore.hasPendingWrite('tasks', id)) return false;
    if (!optionsFor(task).some(option => option.value === newStatus)) {
      notify({ type: 'warning', message: 'هذه الحالة غير متاحة للمهمة الحالية.' });
      return false;
    }
    if (newStatus === 'IN_REVIEW' || newStatus === 'COMPLETED') {
      if (workflow?.requireChecklistComplete && task.checklist?.some((item) => !item.done)) {
        notify({ type: 'warning', message: 'أكمل جميع بنود قائمة التحقق قبل تسليم المهمة أو إكمالها.' });
        return false;
      }
      const cfErr = customFieldsValueError(customFields, task.customFieldValues, 'complete', task.categoryId);
      if (cfErr) {
        notify({ type: 'warning', message: cfErr });
        return false;
      }
    }
    moving.current.add(id);
    setMovingTasks(new Set(moving.current));
    try {
      let reason: string | undefined;
      let noteForDelivery: string | undefined;
      if (newStatus === 'BLOCKED') {
        const answer = await promptDialog({
          title: 'إيقاف المهمة',
          label: 'سبب التوقف',
          message: `ما الذي يعطّل «${task.title}»؟`,
          confirmLabel: 'حفظ الحالة',
          multiline: true,
          required: workflow?.requireBlockedReason,
        });
        if (answer === null) return false;
        reason = answer.trim();
        if (reason.length > BLOCKED_REASON_LIMIT) {
          notify({ type: 'warning', message: `اختصر سبب التوقف إلى ${BLOCKED_REASON_LIMIT} حرف.` });
          return false;
        }
      }
      if ((newStatus === 'IN_REVIEW' || newStatus === 'COMPLETED') && workflow?.requireDeliverableOrNote && !task.deliveryNote?.trim() && !task.deliverables?.length) {
        const answer = await promptDialog({
          title: 'ملاحظة التسليم',
          label: 'ملخص المخرج أو ملاحظة التسليم',
          message: `أضف ملاحظة تسليم للمهمة «${task.title}» قبل إرسالها.`,
          confirmLabel: 'تأكيد التسليم',
          multiline: true,
          required: true,
        });
        if (answer === null) return false;
        noteForDelivery = answer.trim();
        if (!noteForDelivery) return false;
      }
      const current = apiService.getTasks().find(item => item.id === id);
      if (apiService.getCurrentUser().id !== currentUser.id) return false;
      if (!current || !canMove(current) || normalizeTaskStatus(current.status) !== normalizeTaskStatus(task.status) || dataStore.hasPendingWrite('tasks', id)) {
        notify({ type: 'warning', message: 'تغيّرت المهمة. راجع حالتها الحالية قبل المحاولة مجددًا.' });
        return false;
      }
      return await onSaveTask({
        id,
        status: newStatus,
        ...(newStatus === 'BLOCKED' ? { blockedReason: reason } : {}),
        ...(noteForDelivery ? { deliveryNote: noteForDelivery } : {}),
      }) !== false;
    } finally {
      moving.current.delete(id);
      setMovingTasks(new Set(moving.current));
    }
  };

  const handleDelete = async (t: EditorialTask) => {
    const ok = await confirmDialog({
      title: 'حذف المهمة',
      message: `حذف المهمة «${t.title}»؟ سيختفي التكليف من لوحة المسؤول عنه.`,
      confirmLabel: 'حذف المهمة',
      danger: true,
    });
    if (ok) onDeleteTask(t.id);
  };

  // A bulletin story opens its bulletin; the story itself has no address of its own.
  const bulletinOfStory = (storyId: string) => apiService.getBulletinStories().find((s) => s.id === storyId)?.bulletinId;
  const relatedChip = (task: EditorialTask) => {
    if (!task.relatedEntityId || !task.relatedEntityType || task.relatedEntityType === 'GENERAL') return null;
    const snap = task.contextSnapshot;
    const kind = RELATED_ENTITY_LABELS[snap?.kind || task.relatedEntityType] || 'سجل';
    const title = snap?.title || task.relatedEntityTitle || 'بلا عنوان';
    const text = `${kind}: ${title}`;
    const path = relatedTaskPath(task, bulletinOfStory);
    const targetTime = snap?.targetAt && Number.isFinite(Date.parse(snap.targetAt))
      ? new Date(snap.targetAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })
      : snap?.targetAt;
    if (!path || !onOpenLink || !canOpenWorkTarget(currentUser, path)) {
      return (
        <div data-testid="work-context-badge" className="max-w-full rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-2xs text-slate-700 space-y-0.5">
          <div className="flex flex-wrap items-center gap-1 font-semibold">
            <Lock className="w-3 h-3 shrink-0 text-slate-500" aria-hidden="true" />
            <span className="truncate">{text}</span>
            {snap?.subtitle && <span className="text-slate-500">· {snap.subtitle}</span>}
            {targetTime && <span className="text-slate-500 tabular-nums">· {targetTime}</span>}
          </div>
          {snap?.excerpt && <p className="text-slate-600 line-clamp-2 font-normal">{snap.excerpt}</p>}
        </div>
      );
    }
    return (
      <button
        type="button"
        onClick={() => onOpenLink(path)}
        title={`فتح ${text}`}
        className="inline-flex items-center gap-1 max-w-full min-h-8 px-2 py-1 rounded-lg bg-blue-50 text-blue-700 hover:bg-blue-100 text-2xs font-semibold focus-visible:ring-2 focus-visible:ring-blue-500"
      >
        <Link2 className="w-3 h-3 shrink-0" aria-hidden="true" />
        <span className="truncate">{text}</span>
      </button>
    );
  };

  // A focused record bypasses queue filters without overwriting the saved queue.
  useEffect(() => {
    if (!focusId || !focusedTask) return;
    const timer = window.setTimeout(() => {
      const el = document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(focusId)}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      el?.focus({ preventScroll: true });
    }, 60);
    return () => window.clearTimeout(timer);
    // Only when the target changes (not on every task update).
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, !!focusedTask]);

  // One status vocabulary for the board and the table (older tasks use DONE for completed).
  const assigneeOf = (t: EditorialTask) =>
    t.assigneeName || t.assignedToName || apiService.getUsers().find((u) => u.id === (t.assigneeId || t.assignedToId))?.fullName || 'غير مسندة';
  const dueInPeriod = taskPeriodMatcher(period, now, settings.defaultTimezone);
  const assigneeIds = [...new Set((tasks || []).map(task => task.assigneeId || task.assignedToId).filter((id): id is string => !!id))];
  const assigneeOptions = assigneeIds.map(id => ({
    id,
    name: allUsers.find(user => user.id === id)?.fullName
      || (tasks || []).find(task => (task.assigneeId || task.assignedToId) === id)?.assigneeName
      || (tasks || []).find(task => (task.assigneeId || task.assignedToId) === id)?.assignedToName
      || 'غير معروف',
  })).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
  useEffect(() => {
    if (!searchQuery.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void dataStore.searchCollection('tasks', searchQuery, controller.signal).catch(() => undefined);
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [searchQuery]);
  const filteredTasks = (tasks || []).map((t) => ({ ...t, status: normalizeTaskStatus(t.status) as TaskStatus })).filter((t) => {
    if (focusedTask) return t.id === focusedTask.id;
    if (selectedStatus !== 'ALL' && t.status !== selectedStatus) return false;
    if ((assignedOnly || mineOnly) && !isMyTask(t, currentUser.id)) return false;
    if (!focusedTask && !dueInPeriod(t)) return false;
    if (priorityFilter !== 'ALL' && !(priorityFilter === 'URGENT' ? t.priority === 'URGENT' || t.priority === 'CRITICAL' : t.priority === priorityFilter)) return false;
    if (categoryFilter !== 'ALL' && t.categoryId !== categoryFilter) return false;
    if (assigneeFilter !== 'ALL' && (t.assigneeId || t.assignedToId) !== assigneeFilter) return false;
    if (overdueOnly && !taskOverdueMs(t, now)) return false;
    return !searchQuery.trim() || matchesQuery(searchQuery, t.title, t.description, assigneeOf(t), t.relatedEntityTitle);
  });

  const taskCounts = {
    visible: filteredTasks.length,
    open: filteredTasks.filter(task => !isTaskClosed(task.status)).length,
    overdue: filteredTasks.filter(task => taskOverdueMs(task, now) > 0).length,
    blocked: filteredTasks.filter(task => task.status === 'BLOCKED').length,
    urgent: filteredTasks.filter(task => task.priority === 'URGENT' || task.priority === 'CRITICAL').length,
  };
  const followUpRank = (task: EditorialTask) => {
    if (isTaskClosed(task.status)) return 2;
    const needsReview = task.status === 'IN_REVIEW' && canManage(task);
    return needsReview || task.status === 'BLOCKED' || taskOverdueMs(task, now) > 0 ? 0 : 1;
  };
  const listTasks = [...filteredTasks].sort((a, b) => {
    const aRank = followUpRank(a);
    const bRank = followUpRank(b);
    return aRank - bRank || (aRank === 2 ? compareForBoard(a, b, true) : cmp(dueTime(a), dueTime(b)) || compareForBoard(a, b, false));
  });
  const taskListPage = useIncremental(listTasks, 50, `${searchQuery}|${selectedStatus}|${priorityFilter}|${categoryFilter}|${assigneeFilter}|${overdueOnly}|${period}|${mineOnly}|${assignedOnly}`);
  const visibleListTasks = activeTab === 'LIST' ? taskListPageWithStatuses(listTasks, taskListPage.visible.length) : [];
  const selectableVisibleTasks = canAssign ? visibleListTasks.filter((t) => canManage(t)) : [];
  const allVisibleSelected = selectableVisibleTasks.length > 0 && selectableVisibleTasks.every((t) => selectedBulkIds.has(t.id));

  useEffect(() => {
    if (activeTab !== 'LIST' && selectedBulkIds.size > 0) setSelectedBulkIds(new Set());
  }, [activeTab, selectedBulkIds.size]);

  const toggleBulkSelect = (taskId: string) => {
    setSelectedBulkIds((prev) => {
      const next = new Set(prev);
      if (next.has(taskId)) next.delete(taskId);
      else next.add(taskId);
      return next;
    });
  };
  const toggleBulkSelectAll = () => {
    if (allVisibleSelected) {
      setSelectedBulkIds(new Set());
    } else {
      setSelectedBulkIds(new Set(selectableVisibleTasks.map((t) => t.id)));
    }
  };

  const runBulkUpdate = async (
    label: string,
    buildPatch: (task: EditorialTask) => Partial<EditorialTask> | null,
  ) => {
    if (!canAssign || bulkBusy || selectedBulkIds.size === 0) return;
    const targets = filteredTasks.filter(
      (t) =>
        !(t as EditorialTask & { deletedAt?: string | null }).deletedAt &&
        selectedBulkIds.has(t.id) &&
        canManage(t) &&
        !pending(t),
    );
    if (targets.length === 0) return;
    setBulkBusy(true);
    let updated = 0;
    let skipped = 0;
    let failed = 0;
    try {
      for (const task of targets) {
        const patch = buildPatch(task);
        if (!patch) {
          skipped += 1;
          continue;
        }
        const ok = await onSaveTask({ id: task.id, ...patch });
        if (ok !== false) updated += 1;
        else failed += 1;
      }
      setSelectedBulkIds(new Set());
      const parts = [`${label}: تم تحديث ${updated} من ${targets.length}`];
      if (skipped > 0) parts.push(`تخطّي ${skipped} بسبب قواعد المسار`);
      if (failed > 0) parts.push(`تعذر ${failed}`);
      notify({ type: failed > 0 ? 'warning' : 'success', message: parts.join(' · ') });
    } finally {
      setBulkBusy(false);
    }
  };

  const handleBulkStatus = () =>
    void runBulkUpdate('تحديث الحالة', (task) => {
      if (normalizeTaskStatus(task.status) === bulkStatus) return null;
      if (!optionsFor(task).some((o) => o.value === bulkStatus)) return null;
      if (bulkStatus === 'BLOCKED' && workflow?.requireBlockedReason && !task.blockedReason?.trim()) return null;
      if (bulkStatus === 'IN_REVIEW' || bulkStatus === 'COMPLETED') {
        if (workflow?.requireChecklistComplete && task.checklist?.some((c) => !c.done)) return null;
        if (workflow?.requireDeliverableOrNote && !task.deliveryNote?.trim() && !task.deliverables?.length) return null;
        if (customFieldsValueError(customFields, task.customFieldValues, 'complete', task.categoryId)) return null;
      }
      return { status: bulkStatus };
    });

  const handleBulkPriority = () =>
    void runBulkUpdate('تحديث الأولوية', (task) =>
      task.priority === bulkPriority ? null : { priority: bulkPriority },
    );

  const handleBulkReassign = () => {
    const assignee = assignableUsers.find((u) => u.id === bulkAssigneeId);
    if (!assignee) return;
    void runBulkUpdate('إعادة الإسناد', (task) =>
      (task.assigneeId || task.assignedToId) === assignee.id
        ? null
        : { assigneeId: assignee.id, assigneeName: assignee.fullName, assigneeAvatar: assignee.avatarUrl },
    );
  };

  const unifiedEnabledModules = {
    tasks: dataStore.moduleAvailability(currentUser.id, 'tasks') !== false && RbacService.canUseModule(currentUser, 'tasks'),
    assignments:
      dataStore.moduleAvailability(currentUser.id, 'assignments') !== false &&
      RbacService.canUseModule(currentUser, 'assignments') &&
      RbacService.canOpenScreen(currentUser, 'cards'),
    requests:
      !assignedOnly &&
      dataStore.moduleAvailability(currentUser.id, 'requests') !== false &&
      RbacService.canUseModule(currentUser, 'requests') &&
      RbacService.canOpenScreen(currentUser, 'requests'),
    personalTasks:
      !assignedOnly &&
      dataStore.moduleAvailability(currentUser.id, 'personalTasks') !== false &&
      RbacService.canUseModule(currentUser, 'personalTasks') &&
      RbacService.canOpenScreen(currentUser, 'personal-tasks'),
  };
  const assigneeLoadMap = buildAssigneeLoadMap(
    tasks,
    unifiedEnabledModules.assignments ? apiService.getCards() : [],
    apiService.getRoster(),
    now,
  );
  const timelineBuckets = activeTab === 'TIMELINE' ? bucketTasksForTimeline(filteredTasks, now, settings.defaultTimezone) : [];
  const safeCardActor = (forStep = true) => {
    try {
      return apiService.cardActor(undefined, forStep);
    } catch {
      return null;
    }
  };
  const cardActor = activeTab === 'UNIFIED' && unifiedEnabledModules.assignments ? safeCardActor(true) : null;
  const unifiedItems = activeTab === 'UNIFIED'
    ? buildUnifiedWorkItems({
        userId: currentUser.id,
        departmentId: actorDeptId,
        now,
        enabledModules: unifiedEnabledModules,
        assignedOnly,
        tasks,
        cards: unifiedEnabledModules.assignments ? apiService.getCards() : [],
        stepTypes: stepTypesOf(settings),
        canClaimStepFn: cardActor ? (step) => canClaimStep(step, cardActor) : undefined,
        requests: unifiedEnabledModules.requests ? apiService.getRequests() : [],
        personalTasks: unifiedEnabledModules.personalTasks ? apiService.getPersonalTasks() : [],
        searchQuery,
      })
    : [];
  const visibleUnifiedItems = unifiedSourceFilter === 'ALL'
    ? unifiedItems
    : unifiedItems.filter((item) => item.source === unifiedSourceFilter);

  const selectedDeadline = dueDate ? Date.parse(fromLocalInputValue(dueDate)) : NaN;
  const pastDueOpenTask = Number.isFinite(selectedDeadline) && selectedDeadline < now
    && !isTaskClosed(status);

  const columns = TASK_BOARD_COLUMNS;
  const isFinished = (s: TaskStatus) => isTaskClosed(s);
  const focusRing = (id: string) => (focusId === id ? 'ring-2 ring-blue-500 ring-offset-2' : '');

  const pending = (task: EditorialTask) => movingTasks.has(task.id) || dataStore.hasPendingWrite('tasks', task.id);
  const categoryBadge = (task: EditorialTask) => {
    const cat = taskCategoryById(categories, task.categoryId);
    if (!cat) return null;
    return (
      <span className={`inline-flex items-center rounded-md border px-1.5 py-0.5 text-2xs font-bold ${CATEGORY_BADGE_CLASS[cat.color]}`}>
        {cat.name}
      </span>
    );
  };
  const checklistPreview = (task: EditorialTask) => {
    if (!task.checklist?.length) return null;
    const done = task.checklist.filter((c) => c.done).length;
    const interactive = canMove(task) && !pending(task);
    return (
      <div className="space-y-1 rounded-lg border border-slate-100 bg-slate-50/70 p-2">
        <div className="text-2xs font-bold text-slate-600 tabular-nums">قائمة التحقق ({done}/{task.checklist.length})</div>
        <ul className="space-y-1">
          {task.checklist.slice(0, 4).map((item) => (
            <li key={item.id} className="text-2xs text-slate-700">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={!interactive}
                  onChange={() => void handleToggleChecklistItem(task, item.id)}
                  className="size-3.5 accent-emerald-600"
                />
                <span className={item.done ? 'line-through text-slate-400' : ''}>{item.text}</span>
              </label>
            </li>
          ))}
          {task.checklist.length > 4 && (
            <li className="text-2xs text-slate-500">+{task.checklist.length - 4} بنود أخرى</li>
          )}
        </ul>
      </div>
    );
  };
  const movementControl = (task: EditorialTask) => {
    const current = normalizeTaskStatus(task.status);
    const options = canMove(task) ? optionsFor(task, true) : [];
    return <div className="space-y-1">
      {pending(task) && <p role="status" className="text-xs text-slate-600">بانتظار تأكيد نقل المهمة</p>}
      {canClaimTask(task) && (
        <button
          type="button"
          disabled={pending(task)}
          onClick={() => void handleClaimTask(task)}
          className="min-h-10 w-full rounded-lg border border-emerald-300 bg-emerald-50 px-2.5 text-xs font-bold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
        >
          استلام المهمة
        </button>
      )}
      {options.length > 1 ? (
        <select
          aria-label={`حالة المهمة: ${task.title}`}
          value={current}
          disabled={pending(task)}
          onChange={(event) => void handleQuickStatusChange(task, event.target.value as TaskStatus)}
          className="min-h-11 w-full rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-800"
        >
          {options.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      ) : <Badge
        variant={current === 'COMPLETED' ? 'success' : current === 'IN_PROGRESS' ? 'primary' : current === 'BLOCKED' ? 'danger' : current === 'CANCELLED' ? 'default' : 'warning'}
        size="sm"
      >{statusLabel(current, 'task')}</Badge>}
      {current === 'BLOCKED' && task.blockedReason && <p className="text-xs text-rose-800 [overflow-wrap:anywhere]">سبب التوقف: {task.blockedReason}</p>}
    </div>;
  };

  const renderCard = (t: EditorialTask, colStatus: TaskStatus) => (
    <SortableItem
      key={t.id}
      id={t.id}
      container={`col:${colStatus}`}
      label={t.title}
      disabled={!canMove(t) || !optionsFor(t).length || pending(t)}
      data-task-id={t.id}
      tabIndex={-1}
      className={`bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs hover:shadow-md transition-all space-y-2.5 outline-hidden ${focusRing(t.id)}`}
    >
      {({ handle }) => (
      <>
      <div className="flex items-start justify-between gap-2">
        {handle}
        <div className="flex flex-wrap items-center gap-1">
          <Badge
            variant={priorityVariant(t.priority)}
            size="sm"
          >
            {priorityLabel(t.priority)}
          </Badge>
          {categoryBadge(t)}
        </div>
        <div className="flex items-center gap-1">
          {canManage(t) && (
          <button
            type="button"
            onClick={() => handleOpenEdit(t)}
            aria-label={`تعديل المهمة: ${t.title}`}
            title="تعديل المهمة"
            className="p-1.5 text-slate-500 hover:text-slate-800 hover:bg-slate-100 rounded-md"
          >
            <Edit2 className="w-3.5 h-3.5" />
          </button>
          )}
          {canManage(t) && (
          <button
            type="button"
            onClick={() => void handleDelete(t)}
            aria-label={`حذف المهمة: ${t.title}`}
            title="حذف المهمة"
            className="p-1.5 text-red-600 hover:text-red-700 hover:bg-red-50 rounded-md"
          >
            <Trash2 className="w-3.5 h-3.5" />
          </button>
          )}
        </div>
      </div>

      <button
        type="button"
        onClick={() => setSelectedTaskId(t.id)}
        className="text-right text-xs font-bold text-slate-800 hover:text-blue-700 leading-snug w-full focus-visible:outline-2 focus-visible:outline-blue-500 rounded"
      >
        {t.title}
      </button>

      {t.description && (
        <p className="text-2xs text-slate-500 line-clamp-2">{t.description}</p>
      )}

      {((t.checklist?.length ?? 0) > 0 || (t.deliverables?.length ?? 0) > 0) && (
        <div className="flex flex-wrap items-center gap-2 text-2xs font-semibold text-slate-600 tabular-nums">
          {(t.checklist?.length ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5">
              ✓ {t.checklist!.filter((c) => c.done).length}/{t.checklist!.length}
            </span>
          )}
          {(t.deliverables?.length ?? 0) > 0 && (
            <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 text-blue-700 px-1.5 py-0.5">
              <Paperclip className="w-3 h-3" aria-hidden="true" />
              {t.deliverables!.length}
            </span>
          )}
        </div>
      )}

      {checklistPreview(t)}
      {relatedChip(t)}

      <div className="pt-2 border-t border-slate-100 flex items-center justify-between text-2xs text-slate-500">
        <div className="flex items-center gap-1">
          <UserIcon className="w-3 h-3 text-slate-500" />
          <span className="font-semibold text-slate-700">{assigneeOf(t)}</span>
        </div>
        <div className={`flex items-center gap-1 tabular-nums ${taskOverdueMs(t, now) ? 'text-amber-800' : 'text-slate-500'}`}>
          <OverdueBadge task={t} now={now} />
          <Clock className="w-3 h-3" />
          <span>{t.dueDate ? new Date(t.dueDate).toLocaleDateString(appLocale(), { ...zoneOptions(), day: 'numeric', month: 'short' }) : ''}</span>
        </div>
      </div>

      <TaskExecution task={t} now={now} />
      {movementControl(t)}
      <button
        type="button"
        onClick={() => setSelectedTaskId(t.id)}
        className="w-full min-h-10 inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-xs font-bold text-slate-700 transition-colors"
      >
        <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
        التفاصيل والتسليم
      </button>
      </>
      )}
    </SortableItem>
  );

  return (
    <div className="space-y-6">
      {focusId && <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 py-2 text-sm text-slate-700">
        <span>{focusedTask ? 'المهمة المحددة' : 'العنصر المطلوب غير متاح؛ يمكنك متابعة العمل من القائمة.'}</span>
        {focusedTask && (
          <button
            type="button"
            onClick={() => setSelectedTaskId(focusedTask.id)}
            className="min-h-11 px-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
          >
            <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
            التفاصيل والتسليم
          </button>
        )}
        <button type="button" onClick={onClearFocus} className="min-h-11 px-3 inline-flex items-center gap-2 text-blue-700"><X className="w-4 h-4" />عرض كل المهام</button>
      </div>}
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CheckSquare className="w-5 h-5 text-blue-600" />
            المهام
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            {assignedOnly ? 'تابع المهام المسندة إليك وحدّث حالتها أثناء العمل.' : 'المهام المسندة إلى الزملاء ومواعيد تسليمها وحالة تنفيذها.'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div role="group" aria-label="طريقة العرض" className="bg-slate-100 p-1 rounded-xl flex flex-wrap items-center gap-1 text-xs font-bold">
            <button
              type="button"
              aria-pressed={activeTab === 'KANBAN'}
              onClick={() => setActiveTab('KANBAN')}
              className={`min-h-9 px-3 py-1.5 rounded-lg transition-colors ${
                activeTab === 'KANBAN' ? 'bg-white text-blue-600 shadow-2xs' : 'text-slate-600'
              }`}
            >
              لوحة
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'LIST'}
              onClick={() => setActiveTab('LIST')}
              className={`min-h-9 px-3 py-1.5 rounded-lg transition-colors ${
                activeTab === 'LIST' ? 'bg-white text-blue-600 shadow-2xs' : 'text-slate-600'
              }`}
            >
              قائمة
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'TIMELINE'}
              onClick={() => setActiveTab('TIMELINE')}
              className={`min-h-9 px-3 py-1.5 rounded-lg inline-flex items-center gap-1 transition-colors ${
                activeTab === 'TIMELINE' ? 'bg-white text-blue-600 shadow-2xs' : 'text-slate-600'
              }`}
            >
              <CalendarClock className="w-3.5 h-3.5" aria-hidden="true" />
              الجدول الزمني
            </button>
            <button
              type="button"
              aria-pressed={activeTab === 'UNIFIED'}
              onClick={() => setActiveTab('UNIFIED')}
              className={`min-h-9 px-3 py-1.5 rounded-lg inline-flex items-center gap-1 transition-colors ${
                activeTab === 'UNIFIED' ? 'bg-white text-blue-600 shadow-2xs' : 'text-slate-600'
              }`}
            >
              <Inbox className="w-3.5 h-3.5" aria-hidden="true" />
              عملي الموحّد
            </button>
          </div>

          {canCreateTask && (
          <button
            type="button"
            onClick={handleOpenAdd}
            className="flex items-center gap-2 px-4 py-2.5 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-all shadow-xs"
          >
            <Plus className="w-4 h-4" />
            {canAssign ? 'إسناد مهمة جديدة' : 'مهمة جديدة لنفسي'}
          </button>
          )}
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white p-4 rounded-2xl border border-slate-200 shadow-2xs space-y-3">
        <div className="flex flex-col sm:flex-row items-center justify-between gap-3">
        <div className="relative w-full sm:w-80">
          <Search className="w-4 h-4 text-slate-500 absolute right-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id="tasks-search-input"
            type="search"
            aria-label={activeTab === 'UNIFIED' ? 'بحث في عملي الموحّد' : 'بحث في المهام'}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder={activeTab === 'UNIFIED' ? 'بحث في المهام والتكليفات والطلبات...' : 'بحث بالاسم أو الشخص المسؤول...'}
            className="w-full pr-9 pl-4 py-2 bg-white border border-slate-300 rounded-xl text-xs text-slate-800 placeholder:text-slate-400 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 transition-all"
          />
        </div>

        {activeTab !== 'UNIFIED' && (
        <div className="flex flex-wrap items-center gap-2">
          <label htmlFor="tasks-status-filter" className="text-xs text-slate-600 font-medium">الحالة:</label>
          <select
            id="tasks-status-filter"
            value={selectedStatus}
            onChange={(e) => setSelectedStatus(e.target.value)}
            className="px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white text-slate-800 focus:outline-hidden focus:ring-2 focus:ring-blue-500 focus:border-blue-500 font-medium transition-all"
          >
            <option value="ALL">جميع الحالات</option>
            {TASK_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
          </select>
          <label htmlFor="tasks-priority-filter" className="sr-only">الأولوية</label>
          <select id="tasks-priority-filter" aria-label="الأولوية" value={priorityFilter} onChange={event => setPriorityFilter(event.target.value as 'ALL' | NewsPriority)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800">
            <option value="ALL">كل الأولويات</option>
            <option value="URGENT">عاجل</option>
            <option value="HIGH">عالية</option>
            <option value="NORMAL">عادية</option>
            <option value="LOW">منخفضة</option>
          </select>
          <label htmlFor="tasks-category-filter" className="sr-only">التصنيف</label>
          <select id="tasks-category-filter" aria-label="التصنيف" value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800">
            <option value="ALL">كل التصنيفات</option>
            {categories.map((cat) => <option key={cat.id} value={cat.id}>{cat.name}</option>)}
          </select>
          <label htmlFor="tasks-assignee-filter" className="sr-only">المسؤول</label>
          <select id="tasks-assignee-filter" aria-label="المسؤول" value={assigneeFilter} onChange={event => setAssigneeFilter(event.target.value)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800">
            <option value="ALL">كل المسؤولين</option>
            {assigneeOptions.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
          </select>
          <label htmlFor="tasks-overdue-only" className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700">
            <input id="tasks-overdue-only" type="checkbox" checked={overdueOnly} onChange={event => setOverdueOnly(event.target.checked)} className="size-4 accent-amber-600" />
            متأخرة فقط
          </label>
          <div className="inline-flex flex-wrap items-center gap-2 text-xs font-medium text-slate-600">
            <label htmlFor="tasks-period">موعد التسليم</label>
            <select id="tasks-period" value={period} onChange={(event) => setPeriod(event.target.value as TaskPeriod)} className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-xs text-slate-800">
              {TASK_PERIOD_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </div>
          {!assignedOnly && <label htmlFor="tasks-mine-only" className="inline-flex items-center gap-2 min-h-11 px-3 rounded-xl border border-slate-300 bg-white text-xs font-semibold text-slate-700 cursor-pointer has-[:checked]:border-blue-500 has-[:checked]:bg-blue-50 has-[:checked]:text-blue-700">
            <input
              id="tasks-mine-only"
              type="checkbox"
              checked={mineOnly}
              onChange={(e) => setMineOnly(e.target.checked)}
              className="w-4 h-4 accent-blue-600"
            />
            مهامي فقط
          </label>}
          <button type="button" onClick={() => { setSearchQuery(''); setSelectedStatus('ALL'); setPriorityFilter('ALL'); setCategoryFilter('ALL'); setAssigneeFilter('ALL'); setOverdueOnly(false); setPeriod('ALL'); setMineOnly(false); }} className="min-h-11 rounded-xl border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-slate-50">
            إعادة ضبط الفلاتر
          </button>
        </div>
        )}
        </div>
        {activeTab !== 'UNIFIED' && (
          <SavedTaskFilters
            userId={currentUser.id}
            current={{ selectedStatus, priorityFilter, categoryFilter, period, overdueOnly, mineOnly }}
            onApply={(def) => {
              setSelectedStatus(def.selectedStatus);
              setPriorityFilter(def.priorityFilter);
              setCategoryFilter(def.categoryFilter);
              setPeriod(def.period);
              setOverdueOnly(def.overdueOnly);
              if (!assignedOnly) setMineOnly(def.mineOnly);
            }}
          />
        )}
      </div>
      <dl aria-label="مؤشرات المهام" className="grid grid-cols-2 gap-2 sm:grid-cols-5">
        {[
          { label: 'الظاهرة', value: taskCounts.visible },
          { label: 'مفتوحة', value: taskCounts.open },
          { label: 'متأخرة', value: taskCounts.overdue },
          { label: 'متعطلة', value: taskCounts.blocked },
          { label: 'عاجلة', value: taskCounts.urgent },
        ].map(item => <div key={item.label} className="rounded-xl border border-slate-200 bg-white px-3 py-2">
          <dt className="text-xs text-slate-600">{item.label}</dt>
          <dd className="font-mono text-xl font-bold tabular-nums text-slate-900">{item.value}</dd>
        </div>)}
      </dl>

      {/* KANBAN VIEW */}
      {activeTab === 'KANBAN' ? (
        <SortableScope
          onDrop={async ({ id, from, to }) => {
            if (from === to || !to.startsWith('col:')) return;
            const task = tasks.find((x) => x.id === id);
            const next = to.slice(4) as TaskStatus;
            if (!task || !await handleQuickStatusChange(task, next)) return;
            const previous = normalizeTaskStatus(task.status);
            const savedTask = apiService.getTasks().find(item => item.id === id && normalizeTaskStatus(item.status) === next);
            const canUndo = savedTask && optionsFor(savedTask).some(option => option.value === previous);
            notify({
              type: 'success',
              message: `نُقلت «${task.title}» إلى ${statusLabel(next, 'task')}`,
              action: canUndo ? { label: 'تراجع', run: () => { void handleQuickStatusChange(savedTask, previous); } } : undefined,
            });
          }}
        >
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-4">
          {columns.filter((col) => !col.collapsible).map((col) => {
            // Open columns lead with what is urgent and due first; finished work shows the latest first.
            const colTasks = filteredTasks.filter((t) => t.status === col.status).sort((a, b) => compareForBoard(a, b, isFinished(col.status)));

            return (
              <SortableList
                key={col.status}
                id={`col:${col.status}`}
                aria-label={col.label}
                className="bg-slate-50/80 rounded-2xl p-3 border border-slate-200 flex flex-col min-h-[450px]"
              >
                <div className={`flex items-center justify-between pb-3 mb-3 border-b-2 ${col.color}`}>
                  <h3 className="text-xs font-bold text-slate-700">{col.label}</h3>
                  <span className="w-5 h-5 rounded-full bg-white text-slate-700 text-2xs font-bold flex items-center justify-center shadow-2xs font-mono">
                    {colTasks.length}
                  </span>
                </div>

                <div className="space-y-3 flex-1 overflow-y-auto">
                  {colTasks.slice(0, columnLimit(col.status)).map((t) => renderCard(t, col.status))}
                  <ShowMore
                    remaining={Math.max(0, colTasks.length - columnLimit(col.status)) + (searchQuery.trim()
                      ? Number(dataStore.collectionSearchHasMore('tasks', searchQuery))
                      : Number(dataStore.collectionHasMore('tasks')))}
                    onMore={() => {
                      setColumnLimits((c) => ({ ...c, [col.status]: columnLimit(col.status) + 30 }));
                      if (searchQuery.trim()) void dataStore.loadMoreSearchCollection('tasks', searchQuery);
                      else void dataStore.loadMoreCollection('tasks');
                    }}
                    noun="مهمة"
                    className="!py-1"
                  />
                </div>
              </SortableList>
            );
          })}
        </div>
        {columns.filter((col) => col.collapsible).map((col) => {
          const colTasks = filteredTasks.filter((t) => t.status === col.status).sort((a, b) => compareForBoard(a, b, true));
          return (
            <section key={col.status} className="mt-4 bg-slate-50/80 rounded-2xl border border-slate-200">
              <button
                type="button"
                onClick={() => setShowCancelled((v) => !v)}
                aria-expanded={showCancelled}
                aria-controls={`tasks-col-${col.status}`}
                className="w-full min-h-11 flex items-center justify-between gap-2 px-4 rounded-2xl text-xs font-bold text-slate-700 hover:bg-slate-100 focus-visible:ring-2 focus-visible:ring-blue-500"
              >
                <span className="flex items-center gap-2">
                  <ChevronDown className={`w-4 h-4 transition-transform ${showCancelled ? '' : 'rotate-90'}`} aria-hidden="true" />
                  {col.label}
                </span>
                <span className="min-w-5 h-5 px-1 rounded-full bg-white text-slate-700 text-2xs font-bold flex items-center justify-center shadow-2xs font-mono">
                  {colTasks.length}
                </span>
              </button>
              {showCancelled && (
                <div id={`tasks-col-${col.status}`}>
                <SortableList
                  id={`col:${col.status}`}
                  aria-label={col.label}
                  className="p-3 pt-0 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-3 min-h-16"
                >
                  {colTasks.length === 0 && <p className="text-2xs text-slate-500 py-2">لا توجد مهام ملغاة.</p>}
                  {colTasks.slice(0, columnLimit(col.status)).map((t) => renderCard(t, col.status))}
                  <ShowMore
                    remaining={Math.max(0, colTasks.length - columnLimit(col.status)) + (searchQuery.trim()
                      ? Number(dataStore.collectionSearchHasMore('tasks', searchQuery))
                      : Number(dataStore.collectionHasMore('tasks')))}
                    onMore={() => {
                      setColumnLimits((c) => ({ ...c, [col.status]: columnLimit(col.status) + 30 }));
                      if (searchQuery.trim()) void dataStore.loadMoreSearchCollection('tasks', searchQuery);
                      else void dataStore.loadMoreCollection('tasks');
                    }}
                    noun="مهمة"
                    className="!py-1 col-span-full"
                  />
                </SortableList>
                </div>
              )}
            </section>
          );
        })}
        </SortableScope>
      ) : activeTab === 'TIMELINE' ? (
        /* TIMELINE VIEW */
        <div role="region" aria-label="الجدول الزمني للمهام" className="space-y-4">
          {filteredTasks.length === 0 ? (
            <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-xs text-slate-500">
              لا مهام تطابق الفلاتر الحالية.
            </div>
          ) : (
            timelineBuckets.map((bucket) => (
              <section key={bucket.id} className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-2xs">
                <header className={`flex items-center justify-between px-4 py-2.5 border-b ${bucket.accent}`}>
                  <h2 className="text-xs font-bold">{bucket.label}</h2>
                  <span className="min-w-6 h-6 px-1.5 rounded-full bg-white/90 text-slate-800 text-2xs font-bold font-mono inline-flex items-center justify-center">
                    {bucket.tasks.length}
                  </span>
                </header>
                {bucket.tasks.length === 0 ? (
                  <p className="px-4 py-3 text-2xs text-slate-400">لا مهام في هذه الفترة.</p>
                ) : (
                  <ul className="divide-y divide-slate-100">
                    {bucket.tasks.map((t) => (
                      <li key={t.id} data-task-id={t.id} className="p-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3 hover:bg-slate-50/70">
                        <div className="min-w-0 flex-1 space-y-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <Badge variant={priorityVariant(t.priority)} size="sm">{priorityLabel(t.priority)}</Badge>
                            {categoryBadge(t)}
                            <button
                              type="button"
                              onClick={() => setSelectedTaskId(t.id)}
                              className="text-right text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline"
                            >
                              {t.title}
                            </button>
                            <OverdueBadge task={t} now={now} />
                          </div>
                          <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-2xs text-slate-500">
                            <span className="inline-flex items-center gap-1">
                              <UserIcon className="w-3 h-3" aria-hidden="true" />
                              <strong className="text-slate-700">{assigneeOf(t)}</strong>
                            </span>
                            {t.dueDate && (
                              <span className="inline-flex items-center gap-1 tabular-nums">
                                <Clock className="w-3 h-3" aria-hidden="true" />
                                {new Date(t.dueDate).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}
                              </span>
                            )}
                          </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 shrink-0">
                          <div className="w-36">{movementControl(t)}</div>
                          <button
                            type="button"
                            onClick={() => setSelectedTaskId(t.id)}
                            className="min-h-10 px-3 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 text-xs font-bold text-slate-700"
                          >
                            <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                            التفاصيل
                          </button>
                        </div>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            ))
          )}
        </div>
      ) : activeTab === 'UNIFIED' ? (
        /* UNIFIED WORK INBOX VIEW */
        <div role="region" aria-label="صندوق العمل الموحّد" className="space-y-4">
          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setUnifiedSourceFilter('ALL')}
              className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
                unifiedSourceFilter === 'ALL' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
              }`}
            >
              الكل ({unifiedItems.length})
            </button>
            {unifiedEnabledModules.tasks && (
              <button
                type="button"
                onClick={() => setUnifiedSourceFilter('TASK')}
                className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
                  unifiedSourceFilter === 'TASK' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                المهام ({unifiedItems.filter((i) => i.source === 'TASK').length})
              </button>
            )}
            {unifiedEnabledModules.assignments && (
              <button
                type="button"
                onClick={() => setUnifiedSourceFilter('CARD_STEP')}
                className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
                  unifiedSourceFilter === 'CARD_STEP' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                خطوات التكليفات ({unifiedItems.filter((i) => i.source === 'CARD_STEP').length})
              </button>
            )}
            {unifiedEnabledModules.requests && (
              <button
                type="button"
                onClick={() => setUnifiedSourceFilter('REQUEST')}
                className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
                  unifiedSourceFilter === 'REQUEST' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                طلبات الأقسام ({unifiedItems.filter((i) => i.source === 'REQUEST').length})
              </button>
            )}
            {unifiedEnabledModules.personalTasks && (
              <button
                type="button"
                onClick={() => setUnifiedSourceFilter('PERSONAL_TASK')}
                className={`min-h-9 px-3 rounded-xl text-xs font-bold border transition-colors ${
                  unifiedSourceFilter === 'PERSONAL_TASK' ? 'border-blue-500 bg-blue-50 text-blue-700' : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
                }`}
              >
                المهام الشخصية ({unifiedItems.filter((i) => i.source === 'PERSONAL_TASK').length})
              </button>
            )}
          </div>

          <div className="bg-white border border-slate-200 rounded-2xl shadow-2xs overflow-hidden">
            {visibleUnifiedItems.length === 0 ? (
              <p className="py-12 px-4 text-center text-xs text-slate-500">
                لا توجد عناصر مفتوحة في صندوق عملك الموحّد حالياً.
              </p>
            ) : (
              <ul className="divide-y divide-slate-100">
                {visibleUnifiedItems.map((item) => {
                  const canOpen = item.source === 'TASK' ? true : !!onOpenLink && canOpenWorkTarget(currentUser, item.path);
                  return (
                    <li key={item.key} className="p-3.5 hover:bg-slate-50/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                      <div className="min-w-0 flex-1 space-y-1">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-2xs font-bold">
                            {item.sourceLabel}
                          </span>
                          {item.urgent && <Badge variant="danger" size="sm">عاجل</Badge>}
                          {item.blocked && <Badge variant="danger" size="sm">متوقفة</Badge>}
                          {item.overdue && (
                            <span className="px-1.5 py-0.5 rounded-md bg-amber-50 text-amber-800 border border-amber-200 text-2xs font-bold">
                              متأخرة
                            </span>
                          )}
                          <span className="text-2xs text-slate-500 font-semibold">{item.statusLabel}</span>
                        </div>
                        <button
                          type="button"
                          disabled={!canOpen}
                          onClick={() => {
                            if (item.source === 'TASK' && item.taskId) setSelectedTaskId(item.taskId);
                            else if (canOpen) onOpenLink?.(item.path);
                          }}
                          className="text-right text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline disabled:no-underline disabled:text-slate-700 block"
                        >
                          {item.title}
                        </button>
                        {item.subtitle && <p className="text-2xs text-slate-500 line-clamp-1">{item.subtitle}</p>}
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        {item.dueAt && Number.isFinite(Date.parse(item.dueAt)) && (
                          <span className={`inline-flex items-center gap-1 text-2xs tabular-nums ${item.overdue ? 'text-amber-800 font-bold' : 'text-slate-500'}`}>
                            <Clock className="w-3 h-3" aria-hidden="true" />
                            {new Date(item.dueAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}
                          </span>
                        )}
                        {canOpen && (
                          <button
                            type="button"
                            onClick={() => {
                              if (item.source === 'TASK' && item.taskId) setSelectedTaskId(item.taskId);
                              else onOpenLink?.(item.path);
                            }}
                            className="min-h-10 px-3 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:text-blue-700 text-xs font-bold text-slate-700"
                          >
                            {item.source === 'TASK' ? <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" /> : <ExternalLink className="w-3.5 h-3.5" aria-hidden="true" />}
                            فتح
                          </button>
                        )}
                      </div>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : (
        /* LIST VIEW */
        <div role="region" aria-label="قائمة المهام" className="@container/task-list bg-white border border-slate-200 rounded-lg shadow-2xs">
          {canAssign && selectedBulkIds.size > 0 && (
            <div role="region" aria-label="إجراءات جماعية للمهام" className="p-3 bg-blue-50/90 border-b border-blue-200 flex flex-wrap items-center gap-2 text-xs">
              <span className="font-bold text-blue-900">تم تحديد {selectedBulkIds.size} مهمة</span>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="حالة جماعية"
                  value={bulkStatus}
                  disabled={bulkBusy}
                  onChange={(e) => setBulkStatus(e.target.value as TaskStatus)}
                  className="min-h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                >
                  {TASK_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                </select>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={handleBulkStatus}
                  className="min-h-9 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50"
                >
                  تغيير الحالة
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="أولوية جماعية"
                  value={bulkPriority}
                  disabled={bulkBusy}
                  onChange={(e) => setBulkPriority(e.target.value as NewsPriority)}
                  className="min-h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="URGENT">عاجل</option>
                  <option value="HIGH">عالية</option>
                  <option value="NORMAL">عادية</option>
                  <option value="LOW">منخفضة</option>
                </select>
                <button
                  type="button"
                  disabled={bulkBusy}
                  onClick={handleBulkPriority}
                  className="min-h-9 px-2.5 rounded-lg bg-slate-800 hover:bg-slate-900 text-white font-bold disabled:opacity-50"
                >
                  تغيير الأولوية
                </button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <select
                  aria-label="إعادة إسناد جماعية"
                  value={bulkAssigneeId}
                  disabled={bulkBusy}
                  onChange={(e) => setBulkAssigneeId(e.target.value)}
                  className="min-h-9 max-w-64 rounded-lg border border-slate-300 bg-white px-2 text-xs"
                >
                  <option value="">اختر مسؤولاً لإعادة الإسناد...</option>
                  {assignableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {formatAssigneeOptionLabel(u, assigneeLoadMap.get(u.id))}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  disabled={bulkBusy || !bulkAssigneeId}
                  onClick={handleBulkReassign}
                  className="min-h-9 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white font-bold disabled:opacity-50"
                >
                  إعادة إسناد
                </button>
              </div>
              <button
                type="button"
                disabled={bulkBusy}
                onClick={() => setSelectedBulkIds(new Set())}
                className="min-h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold mr-auto"
              >
                إلغاء التحديد
              </button>
            </div>
          )}
          <table role="table" className="@max-[54rem]/task-list:block w-full text-start text-xs">
            <thead role="rowgroup" className="@max-[54rem]/task-list:sr-only">
              <tr role="row" className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
                {canAssign && (
                  <th role="columnheader" scope="col" className="py-3 px-3 w-10 text-center">
                    <input
                      type="checkbox"
                      aria-label="تحديد جميع المهام الظاهرة"
                      checked={allVisibleSelected}
                      disabled={selectableVisibleTasks.length === 0 || bulkBusy}
                      onChange={toggleBulkSelectAll}
                      className="size-4 accent-blue-600"
                    />
                  </th>
                )}
                <th role="columnheader" scope="col" className="py-3 px-4">عنوان المهمة</th>
                <th role="columnheader" scope="col" className="py-3 px-3">الأولوية</th>
                <th role="columnheader" scope="col" className="py-3 px-3">المسؤول المكلف</th>
                <th role="columnheader" scope="col" className="py-3 px-3">تاريخ الاستحقاق</th>
                <th role="columnheader" scope="col" className="py-3 px-3">الحالة</th>
                <th role="columnheader" scope="col" className="py-3 px-4 text-center">إجراءات</th>
              </tr>
            </thead>
            <tbody role="rowgroup" className="@max-[54rem]/task-list:block divide-y divide-slate-200">
              {filteredTasks.length === 0 && (
                <tr role="row" className="@max-[54rem]/task-list:block">
                  <td role="cell" colSpan={canAssign ? 7 : 6} className="@max-[54rem]/task-list:block py-10 px-4 text-center text-slate-500">
                    {period !== 'ALL' ? <>
                      <p>لا مهام تطابق الفترة والفلاتر الحالية.</p>
                      <button type="button" onClick={() => setPeriod('ALL')} className="min-h-11 px-3 text-xs font-bold text-blue-700 hover:underline">عرض كل المواعيد</button>
                    </> : assignedOnly ? 'لا مهام مسندة إليك تطابق التصفية الحالية.' : tasks.length === 0 ? 'لا مهام بعد.' : mineOnly && !searchQuery && selectedStatus === 'ALL' ? 'لا مهام مسندة إليك الآن. ألغِ «مهامي فقط» لرؤية مهام الفريق.' : 'لا مهام تطابق البحث أو التصفية.'}
                  </td>
                </tr>
              )}
              {visibleListTasks.map((t) => (
                <tr role="row" key={t.id} data-task-id={t.id} tabIndex={-1} className={`@max-[54rem]/task-list:grid @max-[54rem]/task-list:grid-cols-2 @max-[54rem]/task-list:gap-x-3 @max-[54rem]/task-list:gap-y-2.5 @max-[54rem]/task-list:p-3 hover:bg-slate-50/70 ${focusId === t.id || selectedBulkIds.has(t.id) ? 'bg-blue-50' : ''}`}>
                  {canAssign && (
                    <td role="cell" className="@min-[54rem]/task-list:px-3 @min-[54rem]/task-list:py-3 text-center">
                      <input
                        type="checkbox"
                        aria-label={`تحديد المهمة: ${t.title}`}
                        checked={selectedBulkIds.has(t.id)}
                        disabled={!canManage(t) || bulkBusy}
                        onChange={() => toggleBulkSelect(t.id)}
                        className="size-4 accent-blue-600"
                      />
                    </td>
                  )}
                  <td role="cell" className="min-w-0 @max-[54rem]/task-list:col-span-2 @min-[54rem]/task-list:px-4 @min-[54rem]/task-list:py-3 font-bold text-slate-800 wrap-anywhere">
                    <div className="space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => setSelectedTaskId(t.id)}
                          className="text-right hover:text-blue-700 hover:underline @max-[54rem]/task-list:text-sm focus-visible:outline-2 focus-visible:outline-blue-500 rounded"
                        >
                          {t.title}
                        </button>
                        {categoryBadge(t)}
                        {(t.checklist?.length ?? 0) > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-slate-100 px-1.5 py-0.5 text-2xs font-semibold text-slate-600 tabular-nums">
                            ✓ {t.checklist!.filter((c) => c.done).length}/{t.checklist!.length}
                          </span>
                        )}
                        {(t.deliverables?.length ?? 0) > 0 && (
                          <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 text-blue-700 px-1.5 py-0.5 text-2xs font-semibold tabular-nums">
                            <Paperclip className="w-3 h-3" aria-hidden="true" />
                            {t.deliverables!.length}
                          </span>
                        )}
                      </div>
                      {t.description && (
                        <p className="text-2xs font-normal text-slate-500 line-clamp-1">{t.description}</p>
                      )}
                      {checklistPreview(t)}
                      {relatedChip(t)}
                    </div>
                  </td>
                  <td role="cell" className="@min-[54rem]/task-list:p-3">
                    <div aria-hidden="true" className="mb-1 text-slate-500 @min-[54rem]/task-list:hidden">الأولوية</div>
                    <Badge variant={priorityVariant(t.priority)} size="sm">
                      {priorityLabel(t.priority)}
                    </Badge>
                  </td>
                  <td role="cell" className="min-w-0 @min-[54rem]/task-list:p-3 text-slate-700 wrap-anywhere">
                    <div aria-hidden="true" className="mb-1 text-slate-500 @min-[54rem]/task-list:hidden">المسؤول المكلف</div>
                    <span className="font-semibold">{assigneeOf(t)}</span>
                  </td>
                  <td role="cell" className="@max-[54rem]/task-list:col-span-2 @min-[54rem]/task-list:p-3 tabular-nums text-slate-600">
                    <div aria-hidden="true" className="mb-1 text-slate-500 @min-[54rem]/task-list:hidden">تاريخ الاستحقاق</div>
                    <div className="flex flex-wrap items-center gap-1">
                      <span className={taskOverdueMs(t, now) ? 'text-amber-800 font-semibold' : ''}>{t.dueDate ? new Date(t.dueDate).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' }) : '—'}</span>
                      <OverdueBadge task={t} now={now} />
                    </div>
                    <TaskExecution task={t} now={now} />
                  </td>
                  <td role="cell" className="min-w-0 @min-[54rem]/task-list:p-3">
                    <div aria-hidden="true" className="mb-1 text-slate-500 @min-[54rem]/task-list:hidden">الحالة</div>
                    {movementControl(t)}
                  </td>
                  <td role="cell" className="@max-[54rem]/task-list:self-end @min-[54rem]/task-list:px-4 @min-[54rem]/task-list:py-3 text-center">
                    <div className="flex items-center justify-end @min-[54rem]/task-list:justify-center gap-1">
                      <button
                        type="button"
                        onClick={() => setSelectedTaskId(t.id)}
                        aria-label={`التفاصيل والتسليم: ${t.title}`}
                        title="التفاصيل والتسليم"
                        className="min-h-11 px-2.5 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-xs font-bold text-slate-700"
                      >
                        <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                        <span className="hidden xl:inline">التفاصيل والتسليم</span>
                      </button>
                      {canManage(t) && (
                      <button
                        type="button"
                        onClick={() => handleOpenEdit(t)}
                        aria-label={`تعديل المهمة: ${t.title}`}
                        title={`تعديل المهمة: ${t.title}`}
                        className="w-11 h-11 inline-flex items-center justify-center text-blue-600 hover:bg-blue-50 rounded"
                      >
                        <Edit2 className="w-4 h-4" />
                      </button>
                      )}
                      {canManage(t) && (
                      <button
                        type="button"
                        onClick={() => void handleDelete(t)}
                        aria-label={`حذف المهمة: ${t.title}`}
                        title={`حذف المهمة: ${t.title}`}
                        className="w-11 h-11 inline-flex items-center justify-center text-red-700 hover:bg-red-50 rounded"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          <ShowMore
            remaining={taskListPage.remaining + (searchQuery.trim()
              ? Number(dataStore.collectionSearchHasMore('tasks', searchQuery))
              : Number(dataStore.collectionHasMore('tasks')))}
            onMore={() => {
              taskListPage.showMore();
              if (searchQuery.trim()) void dataStore.loadMoreSearchCollection('tasks', searchQuery);
              else void dataStore.loadMoreCollection('tasks');
            }}
            noun="مهمة"
            className="border-t border-slate-100"
          />
        </div>
      )}

      {/* Task Add / Edit Modal */}
      <FormPage
        isOpen={isModalOpen}
        draft={draft}
        onClose={() => { if (saving) return false; setIsModalOpen(false); }}
        title={editingTask ? 'تعديل المهمة' : canAssign ? 'إسناد مهمة جديدة' : 'مهمة جديدة لنفسي'}
        maxWidth="md"
      >
        <form onSubmit={handleSubmit} aria-busy={saving} className="space-y-4">
          {saveError && <p role="alert" className="text-sm font-semibold text-rose-700">{saveError}</p>}
          <fieldset disabled={saving} className="space-y-4">
          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="task-title-input" className="block text-xs font-bold text-slate-700">عنوان المهمة *</label>
              {title && (
                <button
                  type="button"
                  onClick={() => setTitle('')}
                  className="text-2xs text-slate-500 hover:text-rose-500"
                >
                  مسح
                </button>
              )}
            </div>
            <input
              id="task-title-input"
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="مثال: تجهيز التقرير أو متابعة طلب القسم"
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-bold focus:ring-2 focus:ring-blue-500"
            />
            {/* Quick Task Templates */}
            {templates.length > 0 && (
              <div className="mt-1.5 flex flex-wrap items-center gap-1">
                <span className="text-2xs text-slate-500 font-bold">قوالب سريعة:</span>
                {templates.map((tmpl) => (
                  <button
                    key={tmpl.id}
                    type="button"
                    onClick={() => applyTemplate(tmpl)}
                    className="min-h-11 text-xs bg-slate-100 hover:bg-blue-50 text-slate-700 hover:text-blue-700 px-2.5 rounded-lg transition-colors"
                  >
                    {tmpl.name}
                  </button>
                ))}
              </div>
            )}
          </div>

          <div>
            <label htmlFor="task-desc-textarea" className="block text-xs font-bold text-slate-700 mb-1">التفاصيل والتوجيهات</label>
            <textarea
              id="task-desc-textarea"
              rows={3}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="وصف المطلوب، الخطوات الأساسية، وأي ملاحظات تنفيذية..."
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label htmlFor="task-category-select" className="block text-xs font-bold text-slate-700 mb-1">تصنيف المهمة</label>
              <select
                id="task-category-select"
                value={categoryId}
                onChange={(e) => setCategoryId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">بلا تصنيف</option>
                {activeCategories.map((cat) => (
                  <option key={cat.id} value={cat.id}>{cat.name}</option>
                ))}
              </select>
            </div>

            <div>
              <label htmlFor="task-assignee-input" className="block text-xs font-bold text-slate-700 mb-1">المسؤول المكلّف</label>
              {canCreateOwn && !editingTask ? (
                <input
                  id="task-assignee-input"
                  type="text"
                  readOnly
                  value={currentUser.fullName}
                  className="w-full px-3 py-2 border border-slate-200 rounded-xl text-xs font-semibold bg-slate-50 text-slate-700"
                />
              ) : (
                <select
                  id="task-assignee-input"
                  value={assigneeId}
                  onChange={(e) => setAssigneeId(e.target.value)}
                  className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
                >
                  {canAssign && workflow?.allowSelfClaim && (
                    <option value="">تركها متاحة للاستلام في القسم</option>
                  )}
                  {assigneeId && !assignableUsers.some(user => user.id === assigneeId) && (
                    <option value={assigneeId} disabled>{allUsers.find(user => user.id === assigneeId)?.fullName || 'اختر مسؤولًا نشطًا'}</option>
                  )}
                  {assignableUsers.map((u) => (
                    <option key={u.id} value={u.id}>
                      {formatAssigneeOptionLabel(u, assigneeLoadMap.get(u.id))}
                    </option>
                  ))}
                </select>
              )}
            </div>
          </div>

          {canAssign && workflow?.allowSelfClaim && !assigneeId && activeDepartments.length > 0 && (
            <div>
              <label htmlFor="task-pool-department" className="block text-xs font-bold text-slate-700 mb-1">القسم المستهدف للاستلام</label>
              <select
                id="task-pool-department"
                value={departmentId}
                onChange={(e) => setDepartmentId(e.target.value)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-semibold focus:ring-2 focus:ring-blue-500 bg-white"
              >
                <option value="">متاحة لجميع الأقسام</option>
                {activeDepartments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
            </div>
          )}

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label htmlFor="task-priority-select" className="block text-xs font-bold text-slate-700 mb-1">درجة الأولوية</label>
              <select
                id="task-priority-select"
                value={priority}
                onChange={(e) => setPriority(e.target.value as NewsPriority)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-bold focus:ring-2 focus:ring-blue-500"
              >
                <option value="URGENT">🔴 عاجل وفوري</option>
                <option value="HIGH">🟠 أولوية عالية</option>
                <option value="NORMAL">🔵 أولوية عادية</option>
                <option value="LOW">⚪ أولوية منخفضة</option>
              </select>
            </div>

            <div>
              <label htmlFor="task-status-select" className="block text-xs font-bold text-slate-700 mb-1">حالة المعالجة</label>
              <select
                id="task-status-select"
                value={status}
                onChange={(e) => setStatus(e.target.value as TaskStatus)}
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white font-bold focus:ring-2 focus:ring-blue-500"
              >
                {(editingTask ? optionsFor(editingTask, true) : INITIAL_STATUS_OPTIONS).map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
              </select>
            </div>
          </div>

          {status === 'BLOCKED' && <label className="block space-y-1 text-xs font-bold text-slate-700">
            سبب التوقف
            <textarea
              value={blockedReason}
              onChange={(event) => setBlockedReason(event.target.value)}
              maxLength={BLOCKED_REASON_LIMIT}
              required={workflow?.requireBlockedReason && (normalizeTaskStatus(editingTask?.status) !== 'BLOCKED' || !!editingTask?.blockedReason)}
              className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900"
              rows={3}
            />
          </label>}

          {/* Checklist Builder */}
          <div className="space-y-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
            <div className="text-xs font-bold text-slate-700">قائمة التحقق ({checklist.length})</div>
            {checklist.length > 0 && (
              <ul className="space-y-1.5">
                {checklist.map((item) => (
                  <li key={item.id} className="flex items-center justify-between gap-2 rounded-lg bg-white px-2.5 py-1.5 border border-slate-200 text-xs">
                    <label className="flex items-center gap-2 flex-1 min-w-0">
                      <input
                        type="checkbox"
                        checked={item.done}
                        onChange={(e) => setChecklist((prev) => prev.map((c) => (c.id === item.id ? { ...c, done: e.target.checked } : c)))}
                        className="size-4 accent-emerald-600"
                      />
                      <span className={`truncate ${item.done ? 'line-through text-slate-400' : 'text-slate-800'}`}>{item.text}</span>
                    </label>
                    <button
                      type="button"
                      onClick={() => setChecklist((prev) => prev.filter((c) => c.id !== item.id))}
                      aria-label={`إزالة البند ${item.text}`}
                      className="p-1 text-slate-400 hover:text-rose-600"
                    >
                      <X className="w-3.5 h-3.5" />
                    </button>
                  </li>
                ))}
              </ul>
            )}
            <div className="flex items-center gap-2">
              <input
                type="text"
                value={newChecklistText}
                onChange={(e) => setNewChecklistText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Enter') {
                    e.preventDefault();
                    handleAddChecklistItem();
                  }
                }}
                placeholder="أضف بند تحقق جديد..."
                maxLength={200}
                className="flex-1 px-2.5 py-1.5 border border-slate-300 rounded-lg text-xs bg-white"
              />
              <button
                type="button"
                onClick={handleAddChecklistItem}
                disabled={!newChecklistText.trim()}
                className="min-h-9 px-3 rounded-lg bg-slate-800 text-white text-xs font-bold disabled:opacity-40"
              >
                إضافة
              </button>
            </div>
          </div>

          {/* Dynamic Custom Fields */}
          {applicableCustomFields(customFields, categoryId || undefined).length > 0 && (
            <div className="space-y-3 rounded-xl border border-slate-200 bg-slate-50/70 p-3">
              <div className="text-xs font-bold text-slate-700">حقول مخصصة</div>
              {applicableCustomFields(customFields, categoryId || undefined).map((field) => {
                const rawVal = customFieldValues[field.id];
                const isReq = (!editingTask && field.requiredOnCreate) ||
                  ((status === 'IN_REVIEW' || status === 'COMPLETED') && field.requiredOnComplete);
                return (
                  <div key={field.id}>
                    {field.kind === 'checkbox' ? (
                      <label className="flex items-center gap-2 text-xs font-semibold text-slate-700">
                        <input
                          type="checkbox"
                          checked={rawVal === true}
                          onChange={(e) => setCustomFieldValues((prev) => ({ ...prev, [field.id]: e.target.checked }))}
                          className="size-4 accent-blue-600"
                        />
                        {field.label}{isReq ? ' *' : ''}
                      </label>
                    ) : (
                      <>
                        <label htmlFor={`task-cf-${field.id}`} className="block text-xs font-bold text-slate-700 mb-1">
                          {field.label}{isReq ? ' *' : ''}
                        </label>
                        {field.kind === 'select' ? (
                          <select
                            id={`task-cf-${field.id}`}
                            value={typeof rawVal === 'string' ? rawVal : ''}
                            required={isReq}
                            onChange={(e) => setCustomFieldValues((prev) => ({ ...prev, [field.id]: e.target.value }))}
                            className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white"
                          >
                            <option value="">اختر...</option>
                            {(field.options || []).map((opt) => <option key={opt} value={opt}>{opt}</option>)}
                          </select>
                        ) : (
                          <input
                            id={`task-cf-${field.id}`}
                            type={field.kind === 'number' ? 'number' : field.kind === 'url' ? 'url' : 'text'}
                            required={isReq}
                            value={rawVal === undefined || rawVal === null ? '' : String(rawVal)}
                            onChange={(e) => {
                              const v = e.target.value;
                              setCustomFieldValues((prev) => {
                                const next = { ...prev };
                                if (v === '') {
                                  delete next[field.id];
                                } else {
                                  next[field.id] = field.kind === 'number' ? Number(v) : v;
                                }
                                return next;
                              });
                            }}
                            className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs bg-white"
                          />
                        )}
                      </>
                    )}
                  </div>
                );
              })}
            </div>
          )}

          {(workflow?.requireDeliverableOrNote || deliveryNote || status === 'IN_REVIEW' || status === 'COMPLETED') && (
            <div>
              <label htmlFor="task-delivery-note" className="block text-xs font-bold text-slate-700 mb-1">
                ملاحظة التسليم {workflow?.requireDeliverableOrNote && (status === 'IN_REVIEW' || status === 'COMPLETED') ? '*' : ''}
              </label>
              <textarea
                id="task-delivery-note"
                rows={2}
                maxLength={3000}
                value={deliveryNote}
                onChange={(e) => setDeliveryNote(e.target.value)}
                placeholder="ملخص ما أُنجز أو رابط/مرجع التسليم..."
                className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs focus:ring-2 focus:ring-blue-500"
              />
            </div>
          )}

          <div>
            <div className="flex items-center justify-between mb-1">
              <label htmlFor="task-due-date-input" className="block text-xs font-bold text-slate-700">تاريخ وموعد التسليم النهائي</label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => handleSetDeadlinePreset(2)}
                  className="text-2xs font-bold text-blue-600 bg-blue-50 px-1.5 py-0.5 rounded hover:bg-blue-100"
                >
                  +2س
                </button>
                <button
                  type="button"
                  onClick={() => handleSetDeadlinePreset(6)}
                  className="text-2xs text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded hover:bg-slate-200"
                >
                  +6س
                </button>
                <button
                  type="button"
                  onClick={() => handleSetDeadlinePreset(24)}
                  className="text-2xs text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded hover:bg-slate-200"
                >
                  غداً
                </button>
              </div>
            </div>
            <input
              id="task-due-date-input"
              type="datetime-local"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="w-full px-3 py-2 border border-slate-300 rounded-xl text-xs font-mono focus:ring-2 focus:ring-blue-500"
              dir="ltr"
            />
            {pastDueOpenTask && <p role="status" className="mt-1 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">موعد التسليم الذي اخترته مضى، والمهمة ما زالت مفتوحة.</p>}
          </div>

          <WorkReminderFields value={reminderOptions} onChange={setReminderOptions} />
          <div className="flex justify-end gap-2 pt-3 border-t border-slate-100">
            <button
              type="button"
              onClick={() => void draft.close(() => setIsModalOpen(false))}
              className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-xl"
            >
              إلغاء
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-5 py-2 text-xs font-bold bg-blue-600 text-white rounded-xl hover:bg-blue-700 shadow-xs"
            >
              {saving ? 'بانتظار تأكيد الخادم…' : 'حفظ المهمة'}
            </button>
          </div>
          </fieldset>
        </form>
      </FormPage>

      <TaskDetailDrawer
        task={selectedTask}
        onClose={() => setSelectedTaskId(null)}
        currentUser={currentUser}
        users={allUsers}
        categories={categories}
        customFields={customFields}
        workflow={workflow}
        canManage={selectedTask ? canManage(selectedTask) : false}
        canEditExecution={selectedTask ? canMove(selectedTask) : false}
        canClaim={selectedTask ? canClaimTask(selectedTask) : false}
        canPromoteToCard={
          !!onOpenLink &&
          dataStore.moduleAvailability(currentUser.id, 'assignments') !== false &&
          RbacService.canUseModule(currentUser, 'assignments') &&
          RbacService.canOpenScreen(currentUser, 'cards') &&
          !!safeCardActor(false)?.canManage &&
          RbacService.acceptsNewAssignments(currentUser)
        }
        pending={selectedTask ? pending(selectedTask) : false}
        onSaveTask={onSaveTask}
        onEdit={(task) => {
          setSelectedTaskId(null);
          handleOpenEdit(task);
        }}
        onDelete={async (task) => {
          await handleDelete(task);
          setSelectedTaskId(null);
        }}
        onClaim={handleClaimTask}
        onPromoteToCard={(task) => {
          queueTaskPromotion(currentUser.id, buildPromotionDraftFromTask(task));
          setSelectedTaskId(null);
          onOpenLink?.('/cards');
        }}
        onOpenLink={onOpenLink}
        relatedPath={selectedTask ? relatedTaskPath(selectedTask, bulletinOfStory) : null}
      />
    </div>
  );
};
