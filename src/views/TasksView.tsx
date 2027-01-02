import type { ProjectColumn } from '../shared/workProjects';
import { UserNameSelect } from '../components/common/UserNameSelect';
import { WORK_QUEUE_LABELS, type WorkQueue } from '../services/router';
import { stationTimeZone } from '../shared/dates';
import { taskAssigneeId, taskAssigneeName } from '../shared/assignedWork';
import { cgWorkDecision } from '../shared/workLogScope';
import { statusLabel } from '../shared/labels';
import { matchesQuery } from '../shared/search';
import { apiService } from '../services/api';
import { RbacService } from '../services/rbacService';
import { TASK_AUTOMATION_PERMISSION } from '../shared/taskAutomationRuntime';
import { attachFocusToCreatedRecord, focusIdForCreation } from '../services/workFocus';
import React, { useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { Plus, CheckSquare, X, PanelLeftOpen, CalendarClock, Inbox, LayoutGrid, List, ListChecks, Workflow } from 'lucide-react';
import { TaskWorkspaceTabs } from '../components/tasks/TaskWorkspaceTabs';
import { TaskDetailDrawer } from '../components/tasks/TaskDetailDrawer';
import { readDefaultSavedTaskFilter, TASK_LIST_DENSITIES, TASK_OPTIONAL_LIST_COLUMNS, type TaskListDensity } from '../services/savedTaskFilters';
import { SavedTaskFilters } from '../components/tasks/SavedTaskFilters';
import { ListViewSharing } from '../components/common/ListViewSharing';
import type { SavedTaskFilterDefinition } from '../services/savedTaskFilters';
import { confirmDialog, promptDialog } from '../services/dialogs';
import { takeMessageTask, type MessageTaskOrigin } from '../services/messageWorkspace';
import { getAssignmentReference, type AssignmentReference } from '../services/taskAssignmentReferences';
import { buildPromotionDraftFromTask, queueTaskPromotion } from '../services/taskPromotion';
import {
  DEFAULT_TASK_VIEW,
  TASK_PERIOD_OPTIONS,
  TASK_STATUS_OPTIONS,
  TASK_VIEWS,
  buildAssigneeLoadMap,
  canChangeTaskStatus,
  isMyTask,
  relatedTaskPath,
  taskPeriodMatcher,
  taskStatusChoices,
  type TaskPeriod,
  type TaskView,
} from '../services/taskBoard';
import { EditorialTask, TaskStatus, NewsPriority, User } from '../types';
import { assignedWorkOnly } from '../shared/assignedWork';
import { assignmentScope } from '../shared/assignmentScope';
import { departmentsOf, departmentWorkScope, findDepartmentId } from '../shared/departments';
import { isTaskClosed, normalizeTaskStatus, taskOverdueMs } from '../shared/taskWorkflow';
import {
  customFieldsValueError,
  taskCategoriesOf,
  taskCustomFieldsOf,
  taskTemplatesOf,
} from '../shared/taskCustomization';
import { dataStore } from '../services/dataStore';
import { ApiError } from '../services/http';
import { pinnedTaskContextKey, readPinnedTaskContexts, readTaskContext, sameTaskSnapshot, setPinnedTaskContext, storeTaskContext, taskContextKey, type TaskContextReference } from '../services/taskContextResume';
import { rememberTaskQueuePosition } from '../services/taskQueueHistory';
import { useLiveData } from '../hooks/useLiveData';
import { useQueueFilter } from '../hooks/useQueueFilter';
import { QueueDateRange } from '../components/common/QueueDateRange';
import { TaskKanbanBoard } from '../components/tasks/TaskKanbanBoard';
import { TaskListTable } from '../components/tasks/TaskListTable';
import { TaskTimelineView } from '../components/tasks/TaskTimelineView';
import { UnifiedWorkInboxView } from '../components/tasks/UnifiedWorkInboxView';
import { TaskFormPage } from '../components/tasks/TaskFormPage';

import { TaskFilterToolbar, taskFilterButton, taskFilterInput, type TaskFilterChip } from '../components/tasks/TaskFilterToolbar';
import type { TaskPageSize } from '../components/tasks/TaskResultsPager';
import type { UnifiedWorkItem, UnifiedWorkSource } from '../services/unifiedWorkInbox';
import { BLOCKED_REASON_LIMIT, TaskCategoryBadge, TASK_SORT_OPTIONS, type TaskSort } from '../components/tasks/taskUiHelpers';
import { RelatedWorkChip } from '../components/tasks/RelatedWorkChip';
import { Badge } from '../components/common/Badge';
import { useConfirmedStatusMotion } from '../components/common/useConfirmedStatusMotion';
import { notify } from '../services/notify';
import { canFocus } from '../shared/focus';

const TaskRuleDraftPreview = React.lazy(() => import('../components/settings/TaskRuleDraftPreview')
  .then(module => ({ default: module.TaskRuleDraftPreview })));
const FollowRules = React.lazy(() => import('../components/tasks/FollowRules')
  .then(module => ({ default: module.FollowRules })));

const viewLabels = {
  UNIFIED: { label: 'الموحّد', accessible: 'عملي الموحّد', icon: Inbox },
  LIST: { label: 'القائمة', accessible: 'قائمة', icon: List },
  KANBAN: { label: 'اللوحة', accessible: 'لوحة', icon: LayoutGrid },
  TIMELINE: { label: 'الخط الزمني', accessible: 'الجدول الزمني', icon: CalendarClock },
} satisfies Record<TaskView, { label: string; accessible: string; icon: typeof Inbox }>;
const priorityOptions = [['URGENT', 'عاجل'], ['HIGH', 'عالية'], ['NORMAL', 'عادية'], ['LOW', 'منخفضة']] as const;

// A two-column task layout needs enough room after the workspace rail. Narrower
// windows still use the regular modal and its existing focus trap.
const splitQuery = '(min-width: 1280px)';
const desktopSplitAvailable = () => window.matchMedia(splitQuery).matches;
const subscribeToSplitWidth = (update: () => void) => {
  const query = window.matchMedia(splitQuery);
  query.addEventListener('change', update);
  return () => query.removeEventListener('change', update);
};
const noDesktopSplit = () => false;

interface TasksViewProps {
  projectBoard?: {columns:ProjectColumn[];archived:boolean;onAdd?:(column:ProjectColumn)=>void;onProjectReorder?:(taskId:string,index:number)=>Promise<void>;};
  taskSections?: React.ReactNode;
  trashLink?: React.ReactNode;
  workQueue?: WorkQueue;
  onClearQueue?: () => void;
  focusId?: string | null;
  onClearFocus?: () => void;
  tasks: EditorialTask[];
  currentUser: User;
  /** Resolves false when the server refused the task (the form then stays open). */
  onSaveTask: (task: Partial<EditorialTask>) => boolean | void | Promise<boolean | void>;
  onDeleteTask: (taskId: string, quiet?: boolean) => Promise<boolean>;
  /** Opens an in-app address (e.g. '/bulletins/<id>') for the record a task was created from. */
  onOpenLink?: (path: string) => void;
  onWorkspaceTaskOpen?: (id: string | null, close?: () => void) => void;
  openNewRequest?: boolean;
  onOpenNewHandled?: () => void;
}

export const TasksView: React.FC<TasksViewProps> = ({
  projectBoard,taskSections, trashLink, workQueue, onClearQueue,
  focusId,
  onClearFocus,
  tasks = [],
  currentUser,
  onSaveTask,
  onDeleteTask,
  onOpenLink,
  onWorkspaceTaskOpen,
  openNewRequest,
  onOpenNewHandled,
}) => {
  useLiveData(projectBoard?['settings','tasks','users']:['settings', 'tasks', 'users', 'roster', 'rosterPlans', 'productionCards', 'requests', 'personalTasks'], 60_000);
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
  const templates = taskTemplatesOf(settings);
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
  const canManageAutomation = canAssign && !!currentUser.stationId && RbacService.hasPermission(currentUser, TASK_AUTOMATION_PERMISSION);
  const canManage = (task: EditorialTask) => {
    if (!teamIds) return canAssign;
    const aid = taskAssigneeId(task);
    if (aid) return teamIds.has(aid);
    return !!workflow?.allowSelfClaim && !!task.departmentId && scope.led.some((d) => d.id === task.departmentId);
  };
  const canClaimTask = (task: EditorialTask) =>
    !task.cgOrigin && !assignedOnly &&
    workflow?.allowSelfClaim === true &&
    RbacService.hasPermission(currentUser, 'tasks.view') &&
    !(taskAssigneeId(task)) &&
    (!task.departmentId || task.departmentId === actorDeptId) &&
    (!task.stationId || !currentUser.stationId || task.stationId === currentUser.stationId);
  // The named default only fills fields without a one-tab preference, including after reload.
  const startingView = useMemo(() => readDefaultSavedTaskFilter(currentUser.id)?.definition, [currentUser.id]);
  const [savedTab, setActiveTabState] = useQueueFilter<TaskView>(currentUser.id, 'tasks', 'view', startingView ? startingView.taskView ?? 'LIST' : DEFAULT_TASK_VIEW, TASK_VIEWS);
  const activeTab = focusId || workQueue ? 'LIST' : savedTab;
  const hasSplitWidth = useSyncExternalStore(subscribeToSplitWidth, desktopSplitAvailable, noDesktopSplit);
  const [splitOwner, setSplitOwner] = useState<string | null>(null);
  const canSplit = hasSplitWidth && activeTab === 'LIST';
  const splitEnabled = canSplit && splitOwner === currentUser.id;
  const setActiveTab = (view: TaskView) => {
    cancelResume();
    if (focusId) onClearFocus?.();
    setActiveTabState(view);
    if (view !== 'LIST' && splitEnabled) setSelection(null);
  };
  /** Status buttons and dragging only on tasks this colleague may move (the server refuses the rest). */
  const canEditExecution = (task: EditorialTask) => canChangeTaskStatus(task, currentUser.id, canManage(task));
  const canMove = (task: EditorialTask) => !projectBoard?.archived && !task.cgOrigin && canEditExecution(task);
  const optionsFor = (t: EditorialTask, includeCurrent = false) =>
    taskStatusChoices(t.status, workflow, canManage(t), includeCurrent);
  const [searchQuery, setSearchQuery] = useQueueFilter(currentUser.id, 'tasks', 'query', startingView?.searchQuery ?? '');
  const [selectedStatus, setSelectedStatus] = useQueueFilter(currentUser.id, 'tasks', 'status', startingView?.selectedStatus ?? 'ALL', TASK_STATUS_OPTIONS.map(option => option.value));
  const [priorityFilter, setPriorityFilter] = useQueueFilter<'ALL' | NewsPriority>(currentUser.id, 'tasks', 'priority', startingView?.priorityFilter ?? 'ALL', ['URGENT', 'HIGH', 'NORMAL', 'LOW']);
  const [categoryFilter, setCategoryFilter] = useQueueFilter(currentUser.id, 'tasks', 'category', categories.some(category => category.id === startingView?.categoryFilter) ? startingView?.categoryFilter ?? 'ALL' : 'ALL', categories.map((c) => c.id));
  const { assigneeIds, assigneeLabels, normalizedTasks } = useMemo(() => {
    const assigneeLabels = new Map<string, string | undefined>();
    const normalizedTasks = tasks.map(task => {
      const id = taskAssigneeId(task);
      if (id && !assigneeLabels.has(id)) assigneeLabels.set(id, taskAssigneeName(task));
      const status = normalizeTaskStatus(task.status) as TaskStatus;
      return status === task.status ? task : { ...task, status };
    });
    return { assigneeIds: [...assigneeLabels.keys()], assigneeLabels, normalizedTasks };
  }, [tasks]);
  const defaultAssignee = !assignedOnly && startingView?.assigneeFilter && assigneeIds.includes(startingView.assigneeFilter)
    ? startingView.assigneeFilter : 'ALL';
  const [assigneeFilter, setAssigneeFilter] = useQueueFilter(currentUser.id, 'tasks', 'assignee', defaultAssignee, assigneeIds);
  const [overdueOnly, setOverdueOnly] = useQueueFilter(currentUser.id, 'tasks', 'overdueOnly', startingView?.overdueOnly ?? false);
  const [period, setPeriod] = useQueueFilter<TaskPeriod>(currentUser.id, 'tasks', 'period', () => {
    if (startingView?.period) return startingView.period;
    if (!assignedOnly) return 'ALL';
    const dueToday = taskPeriodMatcher('TODAY', now, settings.defaultTimezone);
    return tasks.some(task => isMyTask(task, currentUser.id) && dueToday(task)) ? 'TODAY' : 'ALL';
  }, TASK_PERIOD_OPTIONS.map(option => option.value));
  // Colleagues who only carry out tasks start on their own; task managers see the whole team.
  const [periodFrom, setPeriodFrom] = useQueueFilter(currentUser.id, 'tasks', 'periodFrom', startingView?.from ?? '');
  const [periodTo, setPeriodTo] = useQueueFilter(currentUser.id, 'tasks', 'periodTo', startingView?.to ?? '');
  const [sort, setSort] = useQueueFilter<TaskSort>(currentUser.id, 'tasks', 'sort', startingView?.sort ?? 'FOLLOW_UP', TASK_SORT_OPTIONS.map(option => option.value));
  const [pageSize, setPageSize] = useQueueFilter<TaskPageSize>(currentUser.id, 'tasks', 'pageSize', startingView?.pageSize ?? '25', ['25', '50']);
  const [showAssigneeColumn, setShowAssigneeColumn] = useQueueFilter(currentUser.id, 'tasks', 'showAssigneeColumn', startingView?.columns?.includes('assignee') ?? true);
  const [showDueColumn, setShowDueColumn] = useQueueFilter(currentUser.id, 'tasks', 'showDueColumn', startingView?.columns?.includes('due') ?? true);
  const [listDensity, setListDensity] = useQueueFilter<TaskListDensity>(currentUser.id, 'tasks', 'listDensity', startingView?.density ?? 'standard', TASK_LIST_DENSITIES);
  const listColumns = TASK_OPTIONAL_LIST_COLUMNS.filter(column => column === 'assignee' ? showAssigneeColumn : showDueColumn);
  const [unifiedSource, setUnifiedSource] = useQueueFilter<'ALL' | UnifiedWorkSource>(currentUser.id, 'tasks', 'unifiedSource', 'ALL',
    ['TASK', 'CARD_STEP', 'REQUEST', 'PERSONAL_TASK']);
  const [mineOnly, setMineOnly] = useQueueFilter(currentUser.id, 'tasks', 'mineOnly', startingView?.mineOnly ?? !canAssign);
  const [projectCancelled,setProjectCancelled]=useState(false);
  const [showCancelled, setShowCancelled] = useQueueFilter(currentUser.id, 'tasks', 'showCancelled', false);
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [suggestedAssignee,setSuggestedAssignee]=useState<string>();
  const [automationOpen, setAutomationOpen] = useState(false);
  const [guidedAssignment, setGuidedAssignment] = useState(false);
  const [editingTask, setEditingTask] = useState<EditorialTask | null>(null);
  const [selection, setSelection] = useState<{ id: string; owner: string; context?: string } | null>(null);
  const [recheckingSelection, setRecheckingSelection] = useState<typeof selection>(null);
  const [resumeAttempt, setResumeAttempt] = useState<{ key: string; checking: boolean; message?: string } | null>(null);
  const resumeRequest = useRef<AbortController | null>(null);
  const subscribeResumeScope = useMemo(() => (notify: () => void) => dataStore.subscribe(event => {
    if (event.type === 'sync-status' || event.type === 'storage-warning' || event.type === 'server-revision') notify();
  }), []);
  const resumeScope = () => taskContextKey(currentUser.id, dataStore.workspaceDatabase(currentUser.id), currentUser.stationId);
  const contextKey = useSyncExternalStore(subscribeResumeScope, resumeScope, () => null);
  const currentContextKey = useRef(contextKey);
  currentContextKey.current = contextKey;
  const [, refreshPinned] = useState(0);
  const sortOptions = TASK_SORT_OPTIONS.map(option => option.value);
  const pinsEnabled = !projectBoard && !!contextKey && !focusId && !workQueue && !isModalOpen;
  const pinned = pinsEnabled ? readPinnedTaskContexts(contextKey, sortOptions) : [];
  const updatePin = (key: string | null, action: TaskContextReference | string) => {
    const updated = setPinnedTaskContext(key, sortOptions, action);
    if (updated) refreshPinned(revision => revision + 1);
    return updated;
  };
  useEffect(() => {
    const refresh = (event: StorageEvent) => {
      if (contextKey && (event.key === null || event.key === pinnedTaskContextKey(contextKey))) refreshPinned(revision => revision + 1);
    };
    window.addEventListener('storage', refresh);
    return () => window.removeEventListener('storage', refresh);
  }, [contextKey]);
  const forgetUnavailable = (key: string, id: string) => {
    if (readTaskContext(key, sortOptions)?.id === id) storeTaskContext(key, null);
    updatePin(key, id);
  };
  const resumeRef = !projectBoard && !focusId && !workQueue && !selection && !isModalOpen
    ? readTaskContext(contextKey, TASK_SORT_OPTIONS.map(option => option.value)) : null;
  useEffect(() => {
    setResumeAttempt(null);
    return () => {
      resumeRequest.current?.abort();
      resumeRequest.current = null;
    };
  }, [contextKey, focusId, workQueue, isModalOpen]);
  // The initial lookup does not confer permanent access: a station rebind can
  // advance the server revision without transmitting the task in the change feed.
  useEffect(() => {
    if (!selection?.context || selection.context !== contextKey) return;
    const { id, owner, context } = selection;
    let check: AbortController | null = null;
    const stop = () => {
      forgetUnavailable(context, id);
      setSelection(current => current === selection ? null : current);
    };
    const recheck = async (mask: boolean) => {
      check?.abort();
      if (mask) setRecheckingSelection(selection);
      const active = check = new AbortController();
      try {
        const verified = await dataStore.readTaskNotificationReference(owner, id, active.signal);
        if (active.signal.aborted) return;
        if (!verified) { stop(); return; }
        const local = apiService.getTasks().find(task => task.id === id);
        if (!local || !sameTaskSnapshot(local, verified)) {
          setSelection(current => current === selection ? null : current);
          return;
        }
        setRecheckingSelection(current => current === selection ? null : current);
      } catch (error) {
        if (!active.signal.aborted) {
          if (error instanceof ApiError && [403, 404].includes(error.status)) stop();
          // A connection failure closes the drawer but leaves the plain reference for retry.
          else setSelection(current => current === selection ? null : current);
        }
      }
    };
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'server-revision') void recheck(true);
      if (event.type === 'storage-warning' || event.type === 'sync-status' && event.browserOnline === false) {
        check?.abort();
        setSelection(current => current === selection ? null : current);
      }
    });
    const timer = window.setInterval(() => {
      if (!document.hidden) void recheck(false);
    }, 10_000);
    return () => { check?.abort(); unsubscribe(); window.clearInterval(timer); };
  }, [selection, contextKey]);
  const cancelResume = () => {
    resumeRequest.current?.abort();
    resumeRequest.current = null;
    setResumeAttempt(null);
  };
  const detailsOpener = useRef<HTMLElement | null>(null);
  const splitToggle = useRef<HTMLButtonElement>(null);
  const [messageOrigin, setMessageOrigin] = useState<MessageTaskOrigin | null>(null);
  const [assignmentOrigin, setAssignmentOrigin] = useState<AssignmentReference | null>(null);
  const [creationFocus, setCreationFocus] = useState<string | null>(null);
  const requestedFocus = focusIdForCreation(focusId);
  const contextualFocus = !!focusId?.startsWith('assign:');
  const canReadVisibleTask = (task: EditorialTask) => {
    if ((task as EditorialTask & { deletedAt?: string }).deletedAt ||
        dataStore.moduleAvailability(currentUser.id, 'tasks') === false ||
        !RbacService.canUseModule(currentUser, 'tasks')) return false;
    if (assignedOnly) return isMyTask(task, currentUser.id);
    if (!teamIds) return true;
    const assignee = taskAssigneeId(task);
    return assignee ? teamIds.has(assignee) || isMyTask(task, currentUser.id)
      : !!task.departmentId && scope.led.some(department => department.id === task.departmentId);
  };
  // Keep references, not task snapshots: changing accounts, reassignment or a
  // collection update removes the pane as soon as the current record is gone.
  const selectedTask = selection?.owner === currentUser.id && (!selection.context || selection.context === contextKey)
    ? tasks.find(task => task.id === selection.id && canReadVisibleTask(task)) ?? null : null;
  const focusedTask = focusId && ENTITY_ID_PATTERN.test(focusId)
    ? tasks.find(task => task.id === focusId && canReadVisibleTask(task)) : undefined;
  useEffect(() => {
    if (selection && !selectedTask) {
      setSelection(null);
      detailsOpener.current = null;
    }
  }, [selection, selectedTask]);
  const restoreTaskContext = async (item: TaskContextReference, pinnedOpen = false) => {
    if (!contextKey || resumeRequest.current) return;
    if (!dataStore.syncState().browserOnline) {
      setResumeAttempt({ key: contextKey, checking: false, message: 'اتصل بالإنترنت للتحقق من إمكانية فتح المهمة.' });
      return;
    }
    const request = new AbortController();
    resumeRequest.current = request;
    setResumeAttempt({ key: contextKey, checking: true });
    const stillCurrent = () => !request.signal.aborted && resumeRequest.current === request &&
      currentContextKey.current === contextKey && resumeScope() === contextKey;
    const unsubscribePending = pinnedOpen ? dataStore.subscribe(event => {
      if (event.type !== 'server-revision' && event.type !== 'storage-warning' &&
          !(event.type === 'sync-status' && event.browserOnline === false)) return;
      if (resumeRequest.current !== request) return;
      request.abort();
      resumeRequest.current = null;
      setResumeAttempt({ key: contextKey, checking: false, message: 'تغيّر سياق المهمة أثناء التحقق. حاول فتح التبويب مجددًا.' });
    }) : undefined;
    try {
      // This call uses the existing exact reference route bound to the authenticated DB/account.
      const verified = await dataStore.readTaskNotificationReference(currentUser.id, item.id, request.signal);
      if (!stillCurrent()) return;
      if (pinnedOpen && !readPinnedTaskContexts(contextKey, sortOptions).some(tab => tab.id === item.id)) {
        setResumeAttempt(null);
        return;
      }
      if (!dataStore.syncState().browserOnline) {
        setResumeAttempt({ key: contextKey, checking: false, message: 'اتصل بالإنترنت للتحقق من إمكانية فتح المهمة.' });
        return;
      }
      const local = tasks.find(task => task.id === item.id);
      if (!verified || !canReadVisibleTask(verified)) {
        forgetUnavailable(contextKey, item.id);
        setResumeAttempt({ key: contextKey, checking: false, message: 'المهمة السابقة لم تعد متاحة.' });
        return;
      }
      if (!local || !canReadVisibleTask(local) || !sameTaskSnapshot(local, verified)) {
        setResumeAttempt({ key: contextKey, checking: false, message: 'لم تكتمل مزامنة المهمة بعد. حاول مجددًا.' });
        return;
      }
      detailsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setActiveTabState(item.view);
      setSort(item.sort);
      setSplitOwner(item.split && item.view === 'LIST' ? currentUser.id : null);
      storeTaskContext(contextKey, item);
      setSelection({ id: item.id, owner: currentUser.id, context: contextKey });
      setResumeAttempt(null);
    } catch (error) {
      if (stillCurrent()) {
        if (error instanceof ApiError && [403, 404, 409].includes(error.status)) {
          forgetUnavailable(contextKey, item.id);
          setResumeAttempt({ key: contextKey, checking: false, message: 'المهمة السابقة لم تعد متاحة.' });
        } else setResumeAttempt({ key: contextKey, checking: false, message: 'تعذّر التحقق من المهمة الآن. حاول مجددًا.' });
      }
    } finally {
      unsubscribePending?.();
      if (resumeRequest.current === request) resumeRequest.current = null;
    }
  };
  const setSelectedTaskId = (id: string | null) => {
    cancelResume();
    if (id) {
      detailsOpener.current = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      setSelection({ id, owner: currentUser.id });
      const task = tasks.find(entry => entry.id === id);
      if (task && canReadVisibleTask(task)) {
        onWorkspaceTaskOpen?.(id, closeTaskDetails);
        if (!focusId && !workQueue) storeTaskContext(contextKey, { id, view: activeTab, sort, split: splitEnabled });
      }
    } else {
      onWorkspaceTaskOpen?.(null);
      if (selection && readTaskContext(contextKey, TASK_SORT_OPTIONS.map(option => option.value))?.id === selection.id) storeTaskContext(contextKey, null);
      setSelection(null);
    }
  };
  const closeTaskDetails = () => {
    const opener = detailsOpener.current;
    detailsOpener.current = null;
    setSelectedTaskId(null);
    // The ordinary modal restores focus itself. When it became a modal after
    // a resize its original opener can be inside the now-unmounted pane.
    requestAnimationFrame(() => {
      if (document.activeElement !== document.body) return;
      const fallback = splitToggle.current;
      if (canFocus(opener)) opener.focus({ preventScroll: true });
      else if (canFocus(fallback)) fallback.focus({ preventScroll: true });
    });
  };
  const showTaskPane = splitEnabled && !!selectedTask;
  const moving = useRef(new Set<string>());
  const [movingTasks, setMovingTasks] = useState<ReadonlySet<string>>(new Set());
  const { confirmStatus, statusRef } = useConfirmedStatusMotion();

  const handleOpenAdd = (guided = false, suggested?:string) => {
    setSuggestedAssignee(suggested);
    setCreationFocus(null);
    setGuidedAssignment(guided);
    setEditingTask(null);
    setMessageOrigin(null);
    setAssignmentOrigin(null);
    setIsModalOpen(true);
  };

  useEffect(() => {
    if (!requestedFocus) return;
    if (canAssign) {
      handleOpenAdd(true);
      setCreationFocus(requestedFocus);
    } else notify({ type: 'error', message: 'صلاحية إسناد المهام مطلوبة لإنشاء مهمة من المحدد.' });
    onClearFocus?.();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [requestedFocus, canAssign]);

  useEffect(() => {
    if(focusId?.startsWith('assign-person:')){
      const person=focusId.slice('assign-person:'.length);
      if(canAssign&&assignableUsers.some(u=>u.id===person))handleOpenAdd(false,person);
      else notify({type:'error',message:'الموظف غير متاح للإسناد ضمن صلاحياتك الحالية.'});
      onClearFocus?.();
      return;
    }
    if (focusId !== 'new' || !canCreateTask) return;
    handleOpenAdd();
    onClearFocus?.();
  }, [focusId, canCreateTask]);

  useEffect(() => {
    if (!focusId || !contextualFocus) return;
    if (!canAssign) {
      notify({ type: 'error', message: 'صلاحياتك لا تسمح بإسناد هذا التكليف.' });
      onClearFocus?.();
      return;
    }
    let active = true;
    void getAssignmentReference(focusId, currentUser.id).catch(() => null).then(origin => {
      if (!active) return;
      if (origin) {
        handleOpenAdd(true);
        setAssignmentOrigin(origin);
      } else notify({ type: 'error', message: 'تعذر فتح المحتوى المرتبط. افتح المحتوى من قسمه وأعد المحاولة.' });
      onClearFocus?.();
    });
    return () => { active = false; };
    // Start one request per contextual address.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, contextualFocus, canAssign, currentUser.id]);

  useEffect(() => {
    const origin = takeMessageTask(currentUser.id);
    if (!origin || !canCreateTask) return;
    handleOpenAdd(canAssign);
    setMessageOrigin(origin);
  }, [currentUser.id, canCreateTask, canAssign]);

  useEffect(() => {
    if (!openNewRequest) return;
    if (canCreateTask && !isModalOpen) handleOpenAdd();
    onOpenNewHandled?.();
    // Open once per request, using the current form defaults.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [openNewRequest]);

  const handleOpenEdit = (t: EditorialTask) => {
    setSuggestedAssignee(undefined);
    setCreationFocus(null);
    setGuidedAssignment(false);
    setEditingTask(t);
    setMessageOrigin(null);
    setAssignmentOrigin(null);
    setIsModalOpen(true);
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
      const saved = await onSaveTask({
        id,
        status: newStatus,
        ...(newStatus === 'BLOCKED' ? { blockedReason: reason } : {}),
        ...(noteForDelivery ? { deliveryNote: noteForDelivery } : {}),
      });
      confirmStatus(id, normalizeTaskStatus(current.status), normalizeTaskStatus(newStatus), saved);
      return saved === true;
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
  const queuePositionScope = activeTab === 'LIST' && !focusId && !workQueue ? contextKey : null;
  const openTaskReference = (path: string, id: string) => {
    if (queuePositionScope && resumeScope() === queuePositionScope) rememberTaskQueuePosition(queuePositionScope, id);
    onOpenLink?.(path);
  };
  const relatedChip = (task: EditorialTask) => (
    <RelatedWorkChip task={task} currentUser={currentUser} bulletinOfStory={bulletinOfStory}
      onOpenLink={onOpenLink && (path => openTaskReference(path, task.id))} />
  );

  // A focused record bypasses queue filters without overwriting the saved queue.
  const reviewGraphics = !!focusedTask?.cgOrigin && cgWorkDecision({
    user: currentUser, can: key => RbacService.hasPermission(currentUser, key),
  }, focusedTask, departments, settings) === 'approve';
  useEffect(() => {
    if (!focusId || !focusedTask) return;
    // A reviewer following a task link needs the decision controls, not a filtered list.
    if (reviewGraphics && !selectedTask) {
      setSelectedTaskId(focusId);
      return;
    }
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
  const userNames = useMemo(() => new Map(allUsers.map(user => [user.id, user.fullName])), [allUsers]);
  const assigneeOf = (t: EditorialTask) => taskAssigneeName(t) || userNames.get(taskAssigneeId(t) || '') || 'غير مسندة';
  const dueInPeriod = useMemo(() => taskPeriodMatcher(period, now, settings.defaultTimezone, { from: periodFrom, to: periodTo }), [period, now, settings.defaultTimezone, periodFrom, periodTo]);
  const assigneeOptions = useMemo(() => assigneeIds.map(id => ({
    id,
    name: userNames.get(id) || assigneeLabels.get(id) || 'غير معروف',
  })).sort((a, b) => a.name.localeCompare(b.name, 'ar')), [assigneeIds, assigneeLabels, userNames]);
  useEffect(() => {
    if (projectBoard || !searchQuery.trim()) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      void dataStore.searchCollection('tasks', searchQuery, controller.signal).catch(() => undefined);
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [searchQuery,projectBoard]);
  const filteredTasks = useMemo(() => normalizedTasks.filter((t) => {
    if ((t as EditorialTask & { deletedAt?: string }).deletedAt) return false;
    if (focusedTask) return t.id === focusedTask.id;
    if (workQueue) {
      if (isTaskClosed(t.status) || ((assignedOnly || workQueue === 'mine') && !isMyTask(t, currentUser.id))) return false;
      return workQueue === 'late' ? taskOverdueMs(t, now) > 0 : workQueue !== 'blocked' || t.status === 'BLOCKED';
    }
    if (selectedStatus !== 'ALL' && t.status !== selectedStatus) return false;
    if ((assignedOnly || mineOnly) && !isMyTask(t, currentUser.id)) return false;
    if (!dueInPeriod(t)) return false;
    const priority = t.priority === 'CRITICAL' ? 'URGENT' : t.priority === 'MEDIUM' ? 'NORMAL' : t.priority;
    if (priorityFilter !== 'ALL' && priority !== priorityFilter) return false;
    if (categoryFilter !== 'ALL' && t.categoryId !== categoryFilter) return false;
    if (assigneeFilter !== 'ALL' && (taskAssigneeId(t)) !== assigneeFilter) return false;
    if (overdueOnly && !taskOverdueMs(t, now)) return false;
    return !searchQuery.trim() || matchesQuery(searchQuery, t.id, t.title, t.description, assigneeOf(t), t.relatedEntityTitle, t.relatedEntityId);
  }), [normalizedTasks, focusedTask?.id, workQueue, assignedOnly, currentUser.id, now, selectedStatus, mineOnly, dueInPeriod, priorityFilter, categoryFilter, assigneeFilter, overdueOnly, searchQuery, userNames]);

  const unified = activeTab === 'UNIFIED';
  const activeStatus = unified && (selectedStatus === 'COMPLETED' || selectedStatus === 'CANCELLED') ? 'ALL' : selectedStatus;
  const taskCounts = useMemo(() => {
    const hideCancelled = activeTab === 'KANBAN' && !showCancelled && activeStatus !== 'CANCELLED';
    const counts = { visible: 0, open: 0, overdue: 0, blocked: 0, urgent: 0 };
    for (const task of filteredTasks) {
      if (!hideCancelled || task.status !== 'CANCELLED') counts.visible++;
      if (!isTaskClosed(task.status)) counts.open++;
      if (taskOverdueMs(task, now) > 0) counts.overdue++;
      if (task.status === 'BLOCKED') counts.blocked++;
      if (task.priority === 'URGENT' || task.priority === 'CRITICAL') counts.urgent++;
    }
    return counts;
  }, [activeTab, showCancelled, activeStatus, filteredTasks, now]);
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
  const resetKey = JSON.stringify([currentUser.id, focusId, workQueue, searchQuery, activeStatus, priorityFilter, categoryFilter, assigneeFilter,
    overdueOnly, period, mineOnly, assignedOnly, periodFrom, periodTo, sort]);
  const unifiedFilter = (item: UnifiedWorkItem) =>
    (activeStatus === 'ALL' || item.status === activeStatus) &&
    (priorityFilter === 'ALL' || item.priority === priorityFilter) &&
    (categoryFilter === 'ALL' || item.categoryId === categoryFilter) &&
    (!overdueOnly || item.overdue) &&
    dueInPeriod({ dueDate: item.dueAt, status: item.status });
  const clearPeriod = () => { setPeriod('ALL'); setPeriodFrom(''); setPeriodTo(''); };
  const clearFilters = () => {
    setSearchQuery(''); setSelectedStatus('ALL'); setPriorityFilter('ALL'); setCategoryFilter('ALL'); setOverdueOnly(false);
    clearPeriod(); setSort('FOLLOW_UP');
    if (unified) setUnifiedSource('ALL');
    else { setAssigneeFilter('ALL'); setMineOnly(false); }
  };
  const chips: TaskFilterChip[] = [];
  const statusOptions = unified ? TASK_STATUS_OPTIONS.filter(option => !isTaskClosed(option.value)) : TASK_STATUS_OPTIONS;
  const addChip = (label: string | undefined, clear: () => void) => { if (label) chips.push({ label, clear }); };
  addChip(statusOptions.find(option => option.value === activeStatus)?.label, () => setSelectedStatus('ALL'));
  addChip(priorityOptions.find(([value]) => value === priorityFilter)?.[1], () => setPriorityFilter('ALL'));
  if (categoryFilter !== 'ALL') addChip(categories.find(category => category.id === categoryFilter)?.name, () => setCategoryFilter('ALL'));
  if (!unified && assigneeFilter !== 'ALL') addChip(assigneeOptions.find(person => person.id === assigneeFilter)?.name, () => setAssigneeFilter('ALL'));
  if (overdueOnly) addChip('متأخرة فقط', () => setOverdueOnly(false));
  if (!unified && mineOnly && !assignedOnly) addChip('مهامي فقط', () => setMineOnly(false));
  if (period !== 'ALL') addChip(TASK_PERIOD_OPTIONS.find(option => option.value === period)?.label, clearPeriod);
  const assigneeLoadMap = projectBoard?new Map():buildAssigneeLoadMap(
    tasks,
    unifiedEnabledModules.assignments ? apiService.getCards() : [],
    apiService.getDutyRoster(now),
    now,
    stationTimeZone(settings.defaultTimezone) ?? 'UTC',
    apiService.getRosterScheduledUserIds(),
  );
  const safeCardActor = (forStep = true) => {
    try {
      return apiService.cardActor(undefined, forStep);
    } catch {
      return null;
    }
  };
  const pending = (task: EditorialTask) => movingTasks.has(task.id) || dataStore.hasPendingWrite('tasks', task.id);
  const categoryBadge = (task: EditorialTask) => <TaskCategoryBadge categories={categories} categoryId={task.categoryId} />;
  const checklistPreview = (task: EditorialTask, showAll = false) => {
    if (!task.checklist?.length) return null;
    const done = task.checklist.filter((c) => c.done).length;
    const interactive = canMove(task) && !pending(task);
    return (
      <div className="space-y-1 rounded-lg border border-slate-100 bg-slate-50/70 p-2">
        {!showAll && <div className="text-2xs font-bold text-slate-600 tabular-nums">قائمة التحقق ({done}/{task.checklist.length})</div>}
        <ul className="space-y-1">
          {(showAll ? task.checklist : task.checklist.slice(0, 4)).map((item) => (
            <li key={item.id} className="text-2xs text-slate-700">
              <label className="flex min-h-11 cursor-pointer items-center gap-2">
                <input
                  type="checkbox"
                  checked={item.done}
                  disabled={!interactive}
                  onChange={() => void handleToggleChecklistItem(task, item.id)}
                  className="size-6 shrink-0 accent-emerald-600"
                />
                <span className={item.done ? 'line-through text-slate-400' : ''}>{item.text}</span>
              </label>
            </li>
          ))}
          {!showAll && task.checklist.length > 4 && (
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
          ref={statusRef(task.id, current)}
          style={{ '--count-offset': '0px' } as React.CSSProperties}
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
      ><span className="inline-block" ref={statusRef(task.id, current)}>{statusLabel(current, 'task')}</span></Badge>}
      {current === 'BLOCKED' && task.blockedReason && <p className="text-xs text-rose-800 [overflow-wrap:anywhere]">سبب التوقف: {task.blockedReason}</p>}
      {current === 'BLOCKED' && (task.blockerOwnerId || task.blockerReviewAt) && <p className="text-xs text-slate-700">
        المتابعة · {userNames.get(task.blockerOwnerId || '') || 'غير محدد'}
        {task.blockerReviewAt && ' · ' + new Date(task.blockerReviewAt).toLocaleString('ar')}
      </p>}
      {current === 'BLOCKED' && options.some(option => option.value === 'IN_PROGRESS') &&
        !!task.dependsOnTaskIds?.length && task.dependsOnTaskIds.every(id => tasks.some(other => other.id === id && normalizeTaskStatus(other.status) === 'COMPLETED')) &&
        <button type="button" className="min-h-11 text-xs font-bold text-blue-800" disabled={pending(task)}
          onClick={() => void handleQuickStatusChange(task, 'IN_PROGRESS')}>اكتملت المهام السابقة · استئناف العمل</button>}
    </div>;
  };

  const currentSavedView: SavedTaskFilterDefinition = {
    selectedStatus, priorityFilter, categoryFilter, period, from: periodFrom, to: periodTo, overdueOnly,
    mineOnly, searchQuery, sort, assigneeFilter, taskView: unified ? 'LIST' : activeTab, pageSize,
    columns: listColumns, density: activeTab === 'LIST' ? listDensity : undefined,
  };
  const applySavedView = (definition: SavedTaskFilterDefinition) => {
    setActiveTab(definition.taskView ?? 'LIST');
    setSearchQuery(definition.searchQuery ?? '');
    setSort(definition.sort ?? 'FOLLOW_UP');
    setPageSize(definition.pageSize ?? '25');
    setSelectedStatus(definition.selectedStatus);
    setPriorityFilter(definition.priorityFilter);
    setCategoryFilter(definition.categoryFilter);
    setPeriod(definition.period);
    setPeriodFrom(definition.from ?? '');
    setPeriodTo(definition.to ?? '');
    setOverdueOnly(definition.overdueOnly);
    if (definition.density !== undefined) setListDensity(definition.density);
    if (definition.columns !== undefined) {
      setShowAssigneeColumn(definition.columns.includes('assignee'));
      setShowDueColumn(definition.columns.includes('due'));
    }
    if (!assignedOnly) {
      setMineOnly(definition.mineOnly);
      setAssigneeFilter(definition.assigneeFilter ?? 'ALL');
    }
  };

  if(projectBoard)return <TaskKanbanBoard tasks={normalizedTasks} filteredTasks={normalizedTasks} projectColumns={projectBoard.columns} onAdd={projectBoard.onAdd} onProjectReorder={projectBoard.onProjectReorder} bounded now={now} searchQuery="" sort="FOLLOW_UP"
    showCancelled={projectCancelled} onToggleShowCancelled={()=>setProjectCancelled(v=>!v)} canMove={canMove} canManage={()=>false}
    pending={pending} optionsFor={optionsFor} assigneeOf={assigneeOf} categoryBadge={categoryBadge} checklistPreview={checklistPreview} relatedChip={()=>null}
    movementControl={task=>projectBoard.archived?null:movementControl(task)} onQuickStatusChange={handleQuickStatusChange}
    onSelectTask={id=>onOpenLink?.('/tasks/'+encodeURIComponent(id))} onEditTask={task=>onOpenLink?.('/tasks/'+encodeURIComponent(task.id))} onDeleteTask={()=>{}}/>;
  return (
    <div data-midone-daily="tasks" data-task-view={activeTab} className="space-y-3">
      {contextualFocus && <p role="status" className="text-sm text-slate-600">جارٍ فتح التكليف المرتبط…</p>}
      {focusId && !contextualFocus && !requestedFocus && <div className="flex flex-wrap items-center gap-2 border-b border-slate-200 py-2 text-sm text-slate-700">
        <span>{focusedTask ? 'المهمة المحددة' : 'العنصر المطلوب غير متاح؛ يمكنك متابعة العمل من القائمة.'}</span>
        {focusedTask && (
          <button
            type="button"
            onClick={() => setSelectedTaskId(focusedTask.id)}
            className="min-h-11 px-3 inline-flex items-center gap-1.5 rounded-lg bg-blue-600 text-white text-xs font-bold hover:bg-blue-700"
          >
            <PanelLeftOpen className="w-4 h-4" aria-hidden="true" />
            {reviewGraphics ? 'مراجعة الجرافيك' : 'التفاصيل والتسليم'}
          </button>
        )}
        <button type="button" onClick={onClearFocus} className="min-h-11 px-3 inline-flex items-center gap-2 text-blue-700"><X className="w-4 h-4" />عرض كل المهام</button>
      </div>}
      {/* Header */}
      <div className="workspace-heading">
        <div>
          <h1 className="text-xl font-bold text-slate-900 flex items-center gap-2">
            <CheckSquare className="w-5 h-5 text-blue-600" />
            المهام
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            {assignedOnly ? 'تابع المهام المسندة إليك وحدّث حالتها أثناء العمل.' : 'المهمة إجراء محدد له مسؤول وموعد. يجمع العرض الموحّد أيضًا التكليفات والطلبات التي تخصّك.'}
          </p>
        </div>

        <div className="workspace-actions flex flex-wrap items-center gap-2 max-sm:w-full max-sm:gap-1.5 max-sm:[&>button:not(.workspace-trash)]:flex-[1_1_8.5rem] max-sm:[&>button]:justify-center max-sm:[&_svg]:shrink-0">
          {resumeRef && <button type="button"
            aria-busy={resumeAttempt?.key === contextKey && resumeAttempt.checking}
            onClick={() => void restoreTaskContext(resumeRef)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700">
            <CalendarClock size={17} aria-hidden="true" />متابعة المهمة السابقة
          </button>}
          {resumeAttempt?.key === contextKey && resumeAttempt.message && <p role="status" className="basis-full text-xs text-slate-700">{resumeAttempt.message}</p>}
          {canSplit && <button type="button" ref={splitToggle} aria-pressed={splitEnabled} title="عرض التفاصيل بجانب القائمة"
            onClick={() => {
              setSplitOwner(splitEnabled ? null : currentUser.id);
              if (splitEnabled) setSelection(null);
            }}
            className={'inline-flex min-h-11 items-center gap-2 rounded-xl border px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-700 ' +
              (splitEnabled ? 'border-blue-400 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}>
            <PanelLeftOpen size={17} aria-hidden="true" /><span className="task-tool-caption">عرض التفاصيل بجانب القائمة</span>
          </button>}

          <button type="button" title="أتمتة المهام" aria-expanded={automationOpen} aria-controls="task-automation-panel"
            onClick={() => setAutomationOpen(open => !open)}
            className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-slate-300 px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700">
            <Workflow size={17} aria-hidden="true" /><span className="task-tool-caption">أتمتة المهام</span>
          </button>
          {canAssign && (
            <button type="button" title="معالج التكليف" onClick={() => handleOpenAdd(true)}
              className="inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl border border-blue-200 bg-white px-2 text-xs font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-700 sm:px-3 sm:text-sm">
              <ListChecks size={17} aria-hidden="true" /><span className="task-tool-caption">معالج التكليف</span>
            </button>
          )}
          {canCreateTask && (
          <button
            type="button"
            onClick={() => handleOpenAdd()}
            className="inline-flex min-h-11 items-center justify-center gap-1.5 px-2 py-2 bg-blue-600 hover:bg-blue-700 text-white rounded-xl text-xs font-bold transition-colors shadow-xs sm:px-4"
          >
            <Plus className="w-4 h-4" />
            {canAssign ? 'إسناد مهمة جديدة' : 'مهمة جديدة لنفسي'}
          </button>
          )}
          {trashLink}
        </div>
      </div>

      {automationOpen && <div id="task-automation-panel" className="space-y-2" key={[currentUser.id, currentUser.stationId, currentUser.departmentId].join(':')}>
        <React.Suspense fallback={<p role="status" className="text-sm text-slate-600">جارٍ فتح قواعد الأتمتة…</p>}>
          <FollowRules canConfigureSystem={RbacService.hasPermission(currentUser, 'system.settings')} />
          {canManageAutomation && <TaskRuleDraftPreview
            actorId={currentUser.id} stationId={currentUser.stationId ?? null} departmentId={currentUser.departmentId ?? null} canManageAutomation />}
        </React.Suspense>
      </div>}
      {pinned.length > 0 && !selectedTask && <TaskWorkspaceTabs items={pinned}
        checking={resumeAttempt?.key === contextKey && resumeAttempt.checking}
        onOpen={item => void restoreTaskContext(item, true)}
        onClose={id => { cancelResume(); updatePin(contextKey, id); }}
      />}
      <div className="midone-task-view-strip flex flex-wrap items-center justify-between gap-2">
        {taskSections}
        <div data-madar-tabs="" role="group" aria-label="طريقة العرض" className="midone-work-tabs workspace-actions grid w-full min-w-0 grid-cols-4 sm:w-auto gap-1 rounded-2xl border border-slate-200/90 bg-white p-1 shadow-2xs sm:inline-grid">
          {TASK_VIEWS.map(view => {
            const { label, accessible, icon: Icon } = viewLabels[view];
            return <button key={view} type="button" aria-label={accessible} aria-pressed={activeTab === view} onClick={() => { onClearQueue?.(); setActiveTab(view); }}
              className={'flex min-h-11 sm:min-h-9 min-w-0 items-center justify-center gap-1.5 rounded-xl px-2 text-center text-xs font-bold transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 sm:px-3 ' +
                (activeTab === view ? 'bg-blue-600 text-white shadow-2xs' : 'text-slate-600 hover:bg-slate-100/80 hover:text-slate-900')}>
              <Icon size={15} aria-hidden="true" className="hidden shrink-0 min-[390px]:block" />{label}
            </button>;
          })}
        </div>
      </div>
      {workQueue ? <div role="group" aria-label="نطاق قائمة المهام" className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 text-sm">
        <strong>{WORK_QUEUE_LABELS[workQueue]}</strong><span className="text-xs text-slate-600">{filteredTasks.length} مهمة</span>
        <button type="button" className="min-h-11 px-2 font-semibold text-blue-800" onClick={onClearQueue}>العودة إلى عرضي المحفوظ</button>
      </div> :
      <TaskFilterToolbar searchQuery={searchQuery} onSearch={setSearchQuery} unified={unified} sort={sort} onSort={setSort} chips={chips} onReset={clearFilters}
        savedViews={!focusId && !workQueue && <>
          <SavedTaskFilters key={currentUser.id} userId={currentUser.id} canSave={!unified} current={currentSavedView} onApply={applySavedView} />
          <ListViewSharing kind="tasks" current={currentSavedView} onApply={applySavedView} canCopy={!unified} />
        </>}>
        <div className="grid min-w-0 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="grid min-w-0 gap-1 text-xs font-semibold" htmlFor="tasks-status-filter">الحالة
            <select id="tasks-status-filter" className={taskFilterInput} value={activeStatus} onChange={event => setSelectedStatus(event.target.value)}>
              <option value="ALL">جميع الحالات</option>
              {statusOptions.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold" htmlFor="tasks-priority-filter">الأولوية
            <select id="tasks-priority-filter" className={taskFilterInput} value={priorityFilter} onChange={event => setPriorityFilter(event.target.value as 'ALL' | NewsPriority)}>
              <option value="ALL">كل الأولويات</option>
              {priorityOptions.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold" htmlFor="tasks-category-filter">{unified ? 'تصنيف المهام' : 'التصنيف'}
            <select id="tasks-category-filter" className={taskFilterInput} value={categoryFilter} onChange={event => setCategoryFilter(event.target.value)}>
              <option value="ALL">كل التصنيفات</option>
              {categories.map(category => <option key={category.id} value={category.id}>{category.name}</option>)}
            </select>
          </label>
          <label className="grid min-w-0 gap-1 text-xs font-semibold" htmlFor="tasks-period">موعد التسليم
            <select id="tasks-period" className={taskFilterInput} value={period} onChange={event => setPeriod(event.target.value as TaskPeriod)}>
              {TASK_PERIOD_OPTIONS.map(({ value, label }) => <option key={value} value={value}>{label}</option>)}
            </select>
          </label>
          {!unified && !assignedOnly && <div className="grid min-w-0 gap-1 text-xs font-semibold">
            <label htmlFor="tasks-assignee-filter">المسؤول</label>
            <UserNameSelect id="tasks-assignee-filter" className={taskFilterInput} value={assigneeFilter} onChange={event => setAssigneeFilter(event.target.value)}>
              <option value="ALL">كل المسؤولين</option>
              {assigneeOptions.map(user => <option key={user.id} value={user.id}>{user.name}</option>)}
            </UserNameSelect>
          </div>}
        </div>
        {period === 'CUSTOM' && <div className="mt-3"><QueueDateRange from={periodFrom} to={periodTo} onFrom={setPeriodFrom} onTo={setPeriodTo} /></div>}
        {['TODAY', 'WEEK', 'MONTH'].includes(period) && <p className="mt-2 text-xs text-slate-600">تشمل هذه الفترة الأعمال المتأخرة المفتوحة.</p>}
        {unified && categoryFilter !== 'ALL' && <p className="mt-2 text-xs text-slate-600">يعرض التصنيف المهام المطابقة؛ بقية أنواع العمل لا تحمل تصنيف المهام.</p>}
        <div className="mt-2 flex flex-wrap gap-x-4">
          <label className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={overdueOnly} onChange={event => setOverdueOnly(event.target.checked)} className="size-4 accent-blue-700" />متأخرة فقط
          </label>
          {!unified && !assignedOnly && <label className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold">
            <input type="checkbox" checked={mineOnly} onChange={event => setMineOnly(event.target.checked)} className="size-4 accent-blue-700" />مهامي فقط
          </label>}
        </div>
        {!focusId && activeTab === 'LIST' && <fieldset className="mt-3 flex flex-wrap items-center gap-x-4 border-t border-slate-200 pt-2">
          <legend className="text-xs font-semibold">أعمدة المهام الاختيارية</legend>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={showAssigneeColumn} onChange={event => setShowAssigneeColumn(event.target.checked)} className="size-4 accent-blue-700" />المسؤول المكلف
          </label>
          <label className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" checked={showDueColumn} onChange={event => setShowDueColumn(event.target.checked)} className="size-4 accent-blue-700" />تاريخ الاستحقاق
          </label>
          <button type="button" className={taskFilterButton} onClick={() => { setShowAssigneeColumn(true); setShowDueColumn(true); }}>استعادة الأعمدة الافتراضية</button>
        </fieldset>}
        {!focusId && !workQueue && activeTab === 'LIST' && <label className="mt-2 flex flex-wrap items-center gap-2 text-sm font-semibold" htmlFor="tasks-list-density">
          كثافة قائمة المهام
          <select id="tasks-list-density" className={taskFilterInput + ' sm:w-auto'} value={listDensity}
            onChange={event => setListDensity(event.target.value as TaskListDensity)}>
            <option value="standard">عادية</option>
            <option value="compact">مضغوطة</option>
          </select>
        </label>}
      </TaskFilterToolbar>}
      {!unified && <dl aria-label="مؤشرات المهام" className="midone-daily-kpis task-metrics grid grid-cols-6 gap-1.5 sm:grid-cols-5">
        {[
          { label: 'النتائج المطابقة', value: taskCounts.visible },
          { label: 'مفتوحة', value: taskCounts.open },
          { label: 'متأخرة', value: taskCounts.overdue },
          { label: 'متعطلة', value: taskCounts.blocked },
          { label: 'عاجلة', value: taskCounts.urgent },
        ].map(item => <div key={item.label} className="col-span-2 min-w-0 rounded-lg border border-slate-200 bg-white px-2 py-1.5 [&:nth-last-child(-n+2)]:col-span-3 sm:col-span-1 sm:[&:nth-last-child(-n+2)]:col-span-1">
          <dt className="text-xs text-slate-600">{item.label}</dt>
          <dd className="font-mono text-base font-bold tabular-nums text-slate-900">{item.value}</dd>
        </div>)}
      </dl>}

      <div className={showTaskPane ? 'grid min-w-0 items-start gap-4 grid-cols-[minmax(0,1fr)_minmax(20rem,0.7fr)]' : 'min-w-0'}>
        <div className="min-w-0">
      {activeTab === 'KANBAN' ? (
        <TaskKanbanBoard
          tasks={tasks}
          filteredTasks={filteredTasks}
          focusId={focusId}
          now={now}
          searchQuery={searchQuery}
          sort={sort}
          showCancelled={showCancelled}
          onToggleShowCancelled={() => setShowCancelled((v) => !v)}
          canMove={canMove}
          canManage={canManage}
          pending={pending}
          optionsFor={optionsFor}
          assigneeOf={assigneeOf}
          categoryBadge={categoryBadge}
          checklistPreview={checklistPreview}
          relatedChip={relatedChip}
          movementControl={movementControl}
          onQuickStatusChange={handleQuickStatusChange}
          onSelectTask={setSelectedTaskId}
          onEditTask={handleOpenEdit}
          onDeleteTask={handleDelete}
        />
      ) : activeTab === 'TIMELINE' ? (
        <TaskTimelineView
          filteredTasks={filteredTasks}
          now={now}
          defaultTimezone={settings.defaultTimezone}
          sort={sort}
          assigneeOf={assigneeOf}
          categoryBadge={categoryBadge}
          movementControl={movementControl}
          onSelectTask={setSelectedTaskId}
        />
      ) : activeTab === 'UNIFIED' ? (
        <UnifiedWorkInboxView
          currentUser={currentUser}
          actorDeptId={actorDeptId}
          now={now}
          settings={settings}
          enabledModules={unifiedEnabledModules}
          assignedOnly={assignedOnly}
          tasks={tasks}
          searchQuery={searchQuery}
          sort={sort}
          filter={unifiedFilter}
          filterKey={resetKey}
          source={unifiedSource}
          onSource={setUnifiedSource}
          onOpenTeamTasks={canAssign && !assignedOnly ? () => {
            setMineOnly(false);
            setActiveTab('LIST');
          } : undefined}
          taskContext={relatedChip}
          pageSize={pageSize}
          onPageSize={setPageSize}
          onSelectTask={setSelectedTaskId}
          onOpenLink={onOpenLink}
        />
      ) : (
        <TaskListTable
          optionalColumns={focusId || workQueue ? TASK_OPTIONAL_LIST_COLUMNS : listColumns}
          density={focusId || workQueue ? 'standard' : listDensity}
          tasks={tasks}
          filteredTasks={filteredTasks}
          focusId={focusId}
          now={now}
          sort={sort}
          resetKey={resetKey}
          queuePositionScope={queuePositionScope}
          reviewUserId={currentUser.id}
          reviewStationId={currentUser.stationId}
          pageSize={pageSize}
          onPageSize={setPageSize}
          searchQuery={workQueue ? '' : searchQuery}
          selectedStatus={workQueue === 'blocked' ? 'BLOCKED' : workQueue ? 'ALL' : selectedStatus}
          onStatusChange={status => { onClearQueue?.(); setSelectedStatus(status); }}
          period={workQueue ? 'ALL' : period}
          mineOnly={workQueue ? workQueue === 'mine' : mineOnly}
          assignedOnly={assignedOnly}
          canAssign={canAssign}
          assignableUsers={assignableUsers}
          assigneeLoadMap={assigneeLoadMap}
          workflow={workflow}
          customFields={customFields}
          canManage={canManage}
          pending={pending}
          optionsFor={optionsFor}
          assigneeOf={assigneeOf}
          categoryBadge={categoryBadge}
          checklistPreview={checklistPreview}
          relatedChip={relatedChip}
          movementControl={movementControl}
          onSetPeriod={setPeriod}
          onSaveTask={onSaveTask}
          onSelectTask={setSelectedTaskId}
          onEditTask={handleOpenEdit}
          onDeleteTask={handleDelete}
          onRemoveBulkTask={id => onDeleteTask(id, true)}
        />
      )}
        </div>

      <TaskDetailDrawer
        key={selectedTask ? 'task-detail-' + selectedTask.id : 'no-task-detail'}
        task={selectedTask}
        accessPending={!!selection && recheckingSelection === selection}
        workspacePin={pinsEnabled && selectedTask ? {
          pinned: pinned.some(item => item.id === selectedTask.id),
          toggle: () => {
            if (resumeScope() !== contextKey) return;
            const action = pinned.some(item => item.id === selectedTask.id) ? selectedTask.id :
              { id: selectedTask.id, view: activeTab, sort, split: splitEnabled };
            if (!updatePin(contextKey, action)) notify({ type: 'warning', message: 'تعذّر حفظ التبويب. أغلق تبويبًا آخر أو تحقق من تخزين المتصفح.' });
          },
        } : undefined}
        presentation={showTaskPane ? 'inline' : 'modal'}
        onClose={closeTaskDetails}
        currentUser={currentUser}
        users={allUsers}
        categories={categories}
        customFields={customFields}
        workflow={workflow}
        canManage={selectedTask ? canManage(selectedTask) : false}
        canEditExecution={selectedTask ? canEditExecution(selectedTask) : false}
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
        onOpenLink={onOpenLink && selectedTask ? path => openTaskReference(path, selectedTask.id) : onOpenLink}
        relatedPath={selectedTask ? relatedTaskPath(selectedTask, bulletinOfStory) : null}
      />
      </div>

      <TaskFormPage
        suggestedAssignee={suggestedAssignee}
        isOpen={isModalOpen}
        editingTask={editingTask}
        messageOrigin={messageOrigin}
        assignmentOrigin={assignmentOrigin}
        guidedAssignment={guidedAssignment}
        workFocusId={creationFocus}
        onClose={() => { setIsModalOpen(false); setCreationFocus(null); }}
        onDelegated={setSelectedTaskId}
        currentUser={currentUser}
        canAssign={canAssign}
        canCreateOwn={canCreateOwn}
        canCreateTask={canCreateTask}
        canManage={canManage}
        optionsFor={optionsFor}
        allUsers={allUsers}
        assignableUsers={assignableUsers}
        assigneeLoadMap={assigneeLoadMap}
        teamIds={teamIds}
        actorDeptId={actorDeptId}
        activeDepartments={teamIds ? activeDepartments.filter(department => scope.led.some(led => led.id === department.id)) : activeDepartments}
        activeCategories={activeCategories}
        templates={templates}
        customFields={customFields}
        workflow={workflow}
        now={now}
        onSaveTask={async draft => {
          const saved = await onSaveTask(draft);
          if (saved !== false && creationFocus && draft.id && !editingTask) {
            await attachFocusToCreatedRecord(creationFocus, 'tasks', draft.id);
          }
          return saved;
        }}
      />
    </div>
  );
};
