import { UserNameSelect } from '../common/UserNameSelect';
import type { TaskListDensity, TaskOptionalListColumn } from '../../services/savedTaskFilters';
import { BulkStatusPreview } from './BulkStatusPreview';
import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { TableColumnFilter } from '../common/TableColumnFilter';
import { SizedTable, TableSizeGrip } from '../common/SizedTable';
import { taskAssigneeId } from '../../shared/assignedWork';
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronDown, Edit2, ListChecks, PanelLeftOpen, Paperclip, Trash2, UserRound } from 'lucide-react';
import { Badge } from '../common/Badge';
import { TaskResultsPager, useTaskResultsPage, type TaskPageSize } from './TaskResultsPager';
import { OverdueBadge, TaskExecution, cmp, compareForBoard, dueTime, explicitTaskOrder, priorityVariant, type TaskSort } from './taskUiHelpers';
import { dataStore } from '../../services/dataStore';
import { consumeTaskQueuePosition, readTaskQueuePosition } from '../../services/taskQueueHistory';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import {
  TASK_STATUS_OPTIONS,
  formatAssigneeOptionLabel,
  taskListPageWithStatuses,
  type AssigneeLoadInfo,
  type TaskPeriod,
} from '../../services/taskBoard';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { toLocalInputValue } from '../../shared/dates';
import { GregorianDateReadback } from '../common/GregorianDateReadback';
import { priorityLabel } from '../../shared/labels';
import { customFieldsValueError, type TaskCustomFieldDef } from '../../shared/taskCustomization';
import { isTaskClosed, normalizeTaskStatus, taskOverdueMs, type TaskWorkflowRules } from '../../shared/taskWorkflow';
import type { EditorialTask, NewsPriority, TaskStatus, User } from '../../types';

type BulkEdit =
  | { kind: 'status'; value: TaskStatus }
  | { kind: 'priority'; value: NewsPriority }
  | { kind: 'assignee'; value: string };
type BulkOutcome = { id: string; status: 'saved' | 'unchanged' | 'blocked' | 'unconfirmed'; reason?: string };

const bulkLabels = { status: 'تحديث الحالة', priority: 'تحديث الأولوية', assignee: 'إعادة الإسناد' } as const;
const outcomeLabels = {
  saved: 'تم التحديث', unchanged: 'القيمة مطبقة أصلًا', blocked: 'لم ينفّذ', unconfirmed: 'لم يؤكد الخادم التحديث',
} as const;

interface TaskListTableProps {
  optionalColumns: readonly TaskOptionalListColumn[];
  density: TaskListDensity;
  tasks: EditorialTask[];
  filteredTasks: EditorialTask[];
  focusId?: string | null;
  now: number;
  resetKey: string;
  queuePositionScope?: string | null;
  reviewUserId: string;
  reviewStationId?: string;
  pageSize: TaskPageSize;
  onPageSize: (value: TaskPageSize) => void;
  sort: TaskSort;
  searchQuery: string;
  selectedStatus: string;
  onStatusChange: (status: string) => void;
  period: TaskPeriod;
  mineOnly: boolean;
  assignedOnly: boolean;
  canAssign: boolean;
  assignableUsers: User[];
  assigneeLoadMap: Map<string, AssigneeLoadInfo>;
  workflow?: TaskWorkflowRules;
  customFields: TaskCustomFieldDef[];
  canManage: (task: EditorialTask) => boolean;
  pending: (task: EditorialTask) => boolean;
  optionsFor: (task: EditorialTask, includeCurrent?: boolean) => { value: TaskStatus; label: string }[];
  assigneeOf: (task: EditorialTask) => string;
  categoryBadge: (task: EditorialTask) => React.ReactNode;
  checklistPreview: (task: EditorialTask, showAll?: boolean) => React.ReactNode;
  relatedChip: (task: EditorialTask) => React.ReactNode;
  movementControl: (task: EditorialTask) => React.ReactNode;
  onSetPeriod: (period: TaskPeriod) => void;
  onSaveTask: (task: Partial<EditorialTask>) => boolean | void | Promise<boolean | void>;
  onSelectTask: (taskId: string) => void;
  onEditTask: (task: EditorialTask) => void;
  onDeleteTask: (task: EditorialTask) => void | Promise<void>;
  onRemoveBulkTask: (id: string) => Promise<boolean>;
}

export const TaskListTable: React.FC<TaskListTableProps> = ({
  optionalColumns,
  density,
  tasks,
  filteredTasks,
  focusId,
  now,
  resetKey,
  queuePositionScope,
  reviewUserId,
  reviewStationId,
  pageSize,
  onPageSize,
  sort,
  searchQuery,
  selectedStatus,
  onStatusChange,
  period,
  mineOnly,
  assignedOnly,
  canAssign,
  assignableUsers,
  assigneeLoadMap,
  workflow,
  customFields,
  canManage,
  pending,
  optionsFor,
  assigneeOf,
  categoryBadge,
  checklistPreview,
  relatedChip,
  movementControl,
  onSetPeriod,
  onSaveTask,
  onSelectTask,
  onEditTask,
  onDeleteTask,
  onRemoveBulkTask,
}) => {
  const mobileRowSpace = density === 'compact'
    ? '@max-[54rem]/task-list:gap-y-1.5 @max-[54rem]/task-list:p-2'
    : '@max-[54rem]/task-list:gap-y-2.5 @max-[54rem]/task-list:p-3';
  const cellY = density === 'compact' ? '@min-[54rem]/task-list:py-1.5!' : '@min-[54rem]/task-list:py-3';
  const [selectedBulkIds, setSelectedBulkIds] = useState<Set<string>>(() => new Set());
  const [bulkStatus, setBulkStatus] = useState<TaskStatus>('IN_PROGRESS');
  const [bulkPriority, setBulkPriority] = useState<NewsPriority>('HIGH');
  const [bulkAssigneeId, setBulkAssigneeId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);
  const [review, setReview] = useState<{ key: string; ids: string[]; status: TaskStatus } | null>(null);

  const [bulkResult, setBulkResult] = useState<{ scopeKey: string; edit: BulkEdit; rows: BulkOutcome[] } | null>(null);
  const busyUpdate = useRef(false);
  const viewRevision = useRef(0);
  useLayoutEffect(() => { viewRevision.current++; return () => { viewRevision.current++; }; }, [resetKey]);
  useEffect(() => { setSelectedBulkIds(new Set()); setBulkResult(null); }, [resetKey]);

  const followUpRank = (task: EditorialTask) => {
    if (isTaskClosed(task.status)) return 2;
    const needsReview = task.status === 'IN_REVIEW' && canManage(task);
    return needsReview || task.status === 'BLOCKED' || taskOverdueMs(task, now) > 0 ? 0 : 1;
  };
  const listTasks = [...filteredTasks].sort((a, b) => {
    const explicit = explicitTaskOrder(sort, a, b);
    if (explicit) return explicit;
    const aRank = followUpRank(a);
    const bRank = followUpRank(b);
    return aRank - bRank || (aRank === 2 ? compareForBoard(a, b, true) : cmp(dueTime(a), dueTime(b)) || compareForBoard(a, b, false));
  });
  const first = sort === 'FOLLOW_UP' ? taskListPageWithStatuses(listTasks, Number(pageSize)) : [];
  const firstIds = new Set(first.map(task => task.id));
  const ranked = first.length ? [...first, ...listTasks.filter(task => !firstIds.has(task.id))] : listTasks;
  const taskListPage = useTaskResultsPage(ranked, pageSize, resetKey);
  const { page, onPage } = taskListPage;
  useEffect(() => {
    if (!queuePositionScope || !dataStore.isReady()) return;
    const position = readTaskQueuePosition(queuePositionScope);
    if (!position) return;
    const index = ranked.findIndex(task => task.id === position.id);
    if (index < 0) {
      consumeTaskQueuePosition(position, false);
      return;
    }
    const targetPage = Math.floor(index / Number(pageSize)) + 1;
    if (page !== targetPage) {
      onPage(targetPage);
      return;
    }
    const frame = requestAnimationFrame(() => consumeTaskQueuePosition(position, true));
    return () => cancelAnimationFrame(frame);
  }, [queuePositionScope, ranked, pageSize, page, onPage]);
  const visibleListTasks = taskListPage.items;
  const canLoadMore = !focusId && (searchQuery.trim()
    ? dataStore.collectionSearchHasMore('tasks', searchQuery)
    : dataStore.collectionHasMore('tasks'));
  const selectable = (task: EditorialTask) => canAssign && canManage(task) && !pending(task);
  const selectableVisibleTasks = visibleListTasks.filter(selectable);
  const selectableLoadedTasks = filteredTasks.filter(selectable);
  const selectedTargets = selectableLoadedTasks.filter(task => selectedBulkIds.has(task.id));
  const reviewKey = JSON.stringify([resetKey, reviewStationId, [...selectedBulkIds].sort()]);
  useEffect(() => setReview(null), [reviewKey]);
  const selectedOnPage = selectableVisibleTasks.filter(task => selectedBulkIds.has(task.id)).length;

  const updateSelection = (ids: string[], checked: boolean) => {
    setSelectedBulkIds(current => {
      const next = new Set(current);
      for (const id of ids) {
        if (checked) next.add(id);
        else next.delete(id);
      }
      return next;
    });
  };

  const removeSelected = async () => {
    if (bulkBusy || !selectedTargets.length) return;
    const targets = selectedTargets;
    setBulkBusy(true);
    try {
      if (!await confirmDialog({ title: 'حذف المهام المحددة',
        message: 'نقل ' + targets.length + ' من المهام إلى سلة المهام؟', confirmLabel: 'نقل إلى السلة', danger: true, focusCancel: true })) return;
      let confirmed = 0;
      for (const task of targets) {
        if (await onRemoveBulkTask(task.id)) confirmed++;
      }
      setSelectedBulkIds(new Set());
      notify({ type: confirmed === targets.length ? 'success' : 'warning',
        message: 'تأكّد نقل ' + confirmed + ' من ' + targets.length + ' إلى سلة المهام.' });
    } finally { setBulkBusy(false); }
  };

  const buildBulkPatch = (edit: BulkEdit, task: EditorialTask): Partial<EditorialTask> | string | null => {
    if (edit.kind === 'priority') return task.priority === edit.value ? null : { priority: edit.value };
    if (edit.kind === 'assignee') {
      if (taskAssigneeId(task) === edit.value) return null;
      const assignee = assignableUsers.find(user => user.id === edit.value);
      return assignee ? { assigneeId: assignee.id, assigneeName: assignee.fullName, assigneeAvatar: assignee.avatarUrl }
        : 'المسؤول المختار لم يعد متاحًا للإسناد.';
    }
    if (normalizeTaskStatus(task.status) === edit.value) return null;
    if (!optionsFor(task).some(option => option.value === edit.value)) return 'الانتقال إلى الحالة المطلوبة غير متاح لهذه المهمة.';
    if (edit.value === 'BLOCKED' && workflow?.requireBlockedReason && !task.blockedReason?.trim()) return 'يلزم تحديد سبب التعطّل.';
    if (edit.value === 'IN_REVIEW' || edit.value === 'COMPLETED') {
      if (workflow?.requireChecklistComplete && task.checklist?.some(item => !item.done)) return 'يلزم إكمال قائمة التحقق.';
      if (workflow?.requireDeliverableOrNote && !task.deliveryNote?.trim() && !task.deliverables?.length) return 'يلزم إرفاق مخرج أو إدخال ملاحظة التسليم.';
      const fieldError = customFieldsValueError(customFields, task.customFieldValues, 'complete', task.categoryId);
      if (fieldError) return fieldError;
    }
    return { status: edit.value };
  };

  // Read the current authorized/filter scope before each request and after the batch,
  // not only the rows selected at the time the button was clicked.
  const bulkScope = useRef({ selectableLoadedTasks, buildBulkPatch, selectedBulkIds });
  useLayoutEffect(() => {
    bulkScope.current = { selectableLoadedTasks, buildBulkPatch, selectedBulkIds };
  });
  const runBulkUpdate = async (edit: BulkEdit, ids = selectedTargets.map(task => task.id), previous: BulkOutcome[] = []) => {
    if (bulkBusy || busyUpdate.current || !ids.length) return;
    busyUpdate.current = true;
    setBulkBusy(true);
    const revision = viewRevision.current;
    const outcomes = new Map(previous.map(row => [row.id, row]));
    try {
      for (const id of ids) {
        if (viewRevision.current !== revision) return;
        const scope = bulkScope.current;
        const task = scope.selectableLoadedTasks.find(row => row.id === id);
        if (!task || !scope.selectedBulkIds.has(id) || dataStore.hasPendingWrite('tasks', id)) {
          outcomes.set(id, { id, status: 'blocked', reason: 'المهمة لم تعد متاحة لهذا التحديث.' });
          continue;
        }
        const patch = scope.buildBulkPatch(edit, task);
        if (typeof patch === 'string') {
          outcomes.set(id, { id, status: 'blocked', reason: patch });
        } else if (!patch) {
          outcomes.set(id, { id, status: 'unchanged' });
        } else {
          let confirmed = false;
          try { confirmed = await onSaveTask({ id, ...patch }) === true; } catch { /* No confirmed change for this row. */ }
          outcomes.set(id, { id, status: confirmed ? 'saved' : 'unconfirmed' });
        }
      }
      if (viewRevision.current !== revision) return;
      const eligible = new Set(bulkScope.current.selectableLoadedTasks.map(task => task.id));
      setSelectedBulkIds(current => new Set([...current].filter(id => eligible.has(id) &&
        (!outcomes.has(id) || outcomes.get(id)?.status === 'unconfirmed'))));
      setBulkResult({ scopeKey: resetKey, edit, rows: [...outcomes.values()] });
    } finally {
      busyUpdate.current = false;
      setBulkBusy(false);
    }
  };

  const handleBulkReassign = async () => {
    const assignee = assignableUsers.find(user => user.id === bulkAssigneeId);
    if (!assignee || !await confirmDialog({
      title: 'إعادة إسناد المهام', message: `إسناد المهام المحددة إلى «${assignee.fullName}»؟`, confirmLabel: 'إعادة الإسناد',
    })) return;
    void runBulkUpdate({ kind: 'assignee', value: assignee.id });
  };

  const resultForView = bulkResult?.scopeKey === resetKey ? bulkResult : null;
  const readableResults = new Map((resultForView && canAssign ? tasks.filter(canManage) : []).map(task => [task.id, task.title]));
  const outcomeRows = resultForView?.rows.filter(row => readableResults.has(row.id)) ?? [];
  const retryIds = selectedTargets.filter(task => !dataStore.hasPendingWrite('tasks', task.id) &&
    outcomeRows.some(row => row.id === task.id && row.status === 'unconfirmed')).map(task => task.id);

  return (
    <div role="region" aria-label="قائمة المهام" className="@container/task-list bg-white border border-slate-200 rounded-lg shadow-2xs">
      {canAssign && (selectableVisibleTasks.length > 0 || selectedTargets.length > 0) &&
        <div role="group" aria-label="تحديد المهام" className="flex flex-wrap items-center gap-1 border-b border-slate-200 px-2 py-1">
          <SelectionCheckbox label="تحديد صفحة المهام" showLabel disabled={bulkBusy || !selectableVisibleTasks.length}
            checked={selectedOnPage > 0 && selectedOnPage === selectableVisibleTasks.length}
            mixed={selectedOnPage > 0 && selectedOnPage < selectableVisibleTasks.length}
            onChange={checked => updateSelection(selectableVisibleTasks.map(task => task.id), checked)} />
          {selectableLoadedTasks.length > selectableVisibleTasks.length && <button type="button" disabled={bulkBusy}
            className="min-h-11 rounded-lg px-2 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-50"
            onClick={() => setSelectedBulkIds(new Set(selectableLoadedTasks.map(task => task.id)))}>
            تحديد كل المهام المطابقة المحمّلة ({selectableLoadedTasks.length})
          </button>}
        </div>}
      {selectedTargets.length > 0 && (
        <div role="region" aria-label="إجراءات جماعية للمهام" className="p-3 bg-blue-50/90 border-b border-blue-200 flex flex-wrap items-center gap-2 text-xs">
          <span className="font-bold text-blue-900">تم تحديد {selectedTargets.length} مهمة</span>
          <div className="flex flex-wrap items-center gap-1.5">
            <select
              aria-label="حالة جماعية"
              value={bulkStatus}
              disabled={bulkBusy}
              onChange={(e) => { setReview(null); setBulkStatus(e.target.value as TaskStatus); }}
              className="min-h-9 rounded-lg border border-slate-300 bg-white px-2 text-xs"
            >
              {TASK_STATUS_OPTIONS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
            </select>
            <button
              type="button"
              disabled={bulkBusy}
              onClick={() => setReview({ key: reviewKey, ids: selectedTargets.map(task => task.id), status: bulkStatus })}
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
              onClick={() => void runBulkUpdate({ kind: 'priority', value: bulkPriority })}
              className="min-h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-bold disabled:opacity-50"
            >
              تغيير الأولوية
            </button>
          </div>
          <div className="flex flex-wrap items-center gap-1.5">
            <UserNameSelect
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
            </UserNameSelect>
            <button
              type="button"
              disabled={bulkBusy || !bulkAssigneeId}
              onClick={handleBulkReassign}
              className="min-h-9 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50"
            >
              إعادة إسناد
            </button>
          </div>
          <button
            type="button"
            disabled={bulkBusy}
            onClick={() => setSelectedBulkIds(new Set())}
            className="min-h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 font-semibold ms-auto"
          >
            إلغاء التحديد
          </button>
          <button type="button" disabled={bulkBusy} onClick={() => void removeSelected()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2.5 font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
            <Trash2 size={16} aria-hidden /> حذف المحدد ({selectedTargets.length})
          </button>
        </div>
      )}
      {/* A status change can remove the task from the filter without removing access to its receipt. */}
      {review?.key === reviewKey && canAssign && <BulkStatusPreview key={review.key + review.status}
        userId={reviewUserId} ids={review.ids} status={review.status}
        readable={new Map(tasks.filter(task => selectedBulkIds.has(task.id) && canManage(task) &&
          !(task as EditorialTask & { deletedAt?: string | null }).deletedAt).map(task => [task.id, task.title]))}
        check={task => canManage(task) ? buildBulkPatch({ kind: 'status', value: review.status }, task) : 'المهمة غير متاحة لك.'}
        onBusyChange={setBulkBusy} onClose={() => setReview(null)} />}
      {resultForView && outcomeRows.length > 0 && (
        <section aria-label="نتائج التحديث الجماعي للمهام" className="space-y-2 border-b border-slate-200 bg-slate-50 p-3 text-sm">
          <p role="status" className="font-semibold text-slate-900">
            {bulkLabels[resultForView.edit.kind]}: {outcomeRows.filter(row => row.status === 'saved').length} من {outcomeRows.length} تم تحديثها
          </p>
          <ul className="max-h-60 divide-y divide-slate-200 overflow-y-auto">
            {outcomeRows.map(row => <li key={row.id} className="flex flex-wrap items-baseline gap-x-2 py-2">
              <span className="min-w-0 break-words font-semibold text-slate-900">{readableResults.get(row.id)}</span>
              <span className={row.status === 'unconfirmed' ? 'text-amber-800' : 'text-slate-700'}>{outcomeLabels[row.status]}{row.reason ? ': ' + row.reason : ''}</span>
            </li>)}
          </ul>
          <div className="flex flex-wrap gap-2">
            {retryIds.length > 0 && <button type="button" disabled={bulkBusy}
              className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-blue-800 disabled:opacity-50"
              onClick={() => void runBulkUpdate(resultForView.edit, retryIds, resultForView.rows)}>إعادة محاولة غير المؤكد فقط</button>}
            <button type="button" disabled={bulkBusy} className="min-h-11 rounded-lg px-3 font-semibold text-slate-700 disabled:opacity-50"
              onClick={() => setBulkResult(null)}>إغلاق النتائج</button>
          </div>
        </section>
      )}
      <div className="max-w-full overflow-x-auto">
      <SizedTable preference="tasks" role="table" className="workspace-dense-table @max-[54rem]/task-list:block w-full text-start text-xs">
        <thead role="rowgroup" className="@max-[54rem]/task-list:sr-only">
          <tr role="row" className="bg-slate-50 border-b border-slate-200 text-slate-600 font-bold">
            {canAssign && (
              <th role="columnheader" scope="col" className="py-3 px-3 w-10 text-center">
                <span className="sr-only">التحديد</span>
              </th>
            )}
            <th role="columnheader" scope="col" className="py-3 px-4" aria-label="عنوان المهمة">عنوان المهمة<TableSizeGrip axis="column" id="title" label="عنوان المهمة" className="lg:@min-[54rem]/task-list:flex" min={160} /></th>
            <th role="columnheader" scope="col" className="py-3 px-3" aria-label="الأولوية">الأولوية<TableSizeGrip axis="column" id="priority" label="الأولوية" className="lg:@min-[54rem]/task-list:flex" /></th>
            {optionalColumns.includes('assignee') && <th role="columnheader" scope="col" className="py-3 px-3" aria-label="المسؤول المكلف">المسؤول المكلف<TableSizeGrip axis="column" id="assignee" label="المسؤول المكلف" className="lg:@min-[54rem]/task-list:flex" /></th>}
            {optionalColumns.includes('due') && <th role="columnheader" scope="col" className="py-3 px-3" aria-label="تاريخ الاستحقاق">تاريخ الاستحقاق<TableSizeGrip axis="column" id="due" label="تاريخ الاستحقاق" className="lg:@min-[54rem]/task-list:flex" min={112} /></th>}
            <th role="columnheader" scope="col" className="py-3 px-3" aria-label="الحالة">الحالة<TableColumnFilter label="حالة المهمة" value={selectedStatus} allLabel="كل الحالات"
              options={TASK_STATUS_OPTIONS} onChange={onStatusChange} className="lg:@min-[54rem]/task-list:inline-flex" />
              <TableSizeGrip axis="column" id="status" label="الحالة" className="lg:@min-[54rem]/task-list:flex" min={112} /></th>
            <th role="columnheader" scope="col" className="py-3 px-4 text-center" aria-label="إجراءات">إجراءات<TableSizeGrip axis="column" id="actions" label="إجراءات" className="lg:@min-[54rem]/task-list:flex" min={132} /></th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="@max-[54rem]/task-list:block divide-y divide-slate-200">
          {filteredTasks.length === 0 && (
            <tr role="row" className="@max-[54rem]/task-list:block">
              <td role="cell" colSpan={(canAssign ? 5 : 4) + optionalColumns.length} className="@max-[54rem]/task-list:block py-10 px-4 text-center text-slate-500">
                {period !== 'ALL' ? (
                  <>
                    <p>لا مهام تطابق الفترة والفلاتر الحالية.</p>
                    <button type="button" onClick={() => onSetPeriod('ALL')} className="min-h-11 px-3 text-xs font-bold text-blue-700 hover:underline">عرض كل المواعيد</button>
                  </>
                ) : assignedOnly ? 'لا مهام مسندة إليك تطابق التصفية الحالية.' : tasks.length === 0 ? 'لا مهام بعد.' : mineOnly && !searchQuery && selectedStatus === 'ALL' ? 'لا مهام مسندة إليك الآن. ألغِ «مهامي فقط» لرؤية مهام الفريق.' : 'لا مهام تطابق البحث أو التصفية.'}
              </td>
            </tr>
          )}
          {visibleListTasks.map((t) => (
            <tr role="row" key={t.id} data-task-id={t.id} tabIndex={-1} className={`@max-[54rem]/task-list:grid @max-[54rem]/task-list:grid-cols-2 @max-[54rem]/task-list:gap-x-3 ${mobileRowSpace} hover:bg-slate-50/70 ${focusId === t.id || selectedBulkIds.has(t.id) ? 'bg-blue-50' : ''}`}>
              {canAssign && (
                <td role="cell" data-task-column="select" className={`@min-[54rem]/task-list:px-3 ${cellY} text-center`}>
                  <SelectionCheckbox label={'تحديد المهمة: ' + t.title} checked={selectedBulkIds.has(t.id)}
                    disabled={!selectable(t) || bulkBusy} onChange={checked => updateSelection([t.id], checked)} />
                </td>
              )}
              <td role="cell" className={`min-w-0 @max-[54rem]/task-list:col-span-2 @min-[54rem]/task-list:px-4 ${cellY} font-bold text-slate-800 wrap-anywhere`}>
                <TableSizeGrip axis="row" id={t.id} label={t.title} className="lg:@min-[54rem]/task-list:flex" />
                <div className={t.checklist?.length ? 'task-row-summary grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-1.5 gap-y-1' : 'task-row-summary space-y-1'}>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectTask(t.id)}
                      title={t.title}
                      className="min-w-0 max-w-full text-start hover:text-blue-700 hover:underline @max-[54rem]/task-list:text-sm focus-visible:outline-2 focus-visible:outline-blue-500 rounded"
                    >
                      <bdi dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{t.title}</bdi>
                    </button>
                    {categoryBadge(t)}
                    {(t.deliverables?.length ?? 0) > 0 && (
                      <span className="inline-flex items-center gap-1 rounded-md bg-blue-50 text-blue-700 px-1.5 py-0.5 text-2xs font-semibold tabular-nums">
                        <Paperclip className="w-3 h-3" aria-hidden="true" />
                        {t.deliverables!.length}
                      </span>
                    )}
                  </div>
                  {t.description && (
                    <p title={t.description} className="text-2xs font-normal text-slate-500 line-clamp-1">{t.description}</p>
                  )}
                  {!!t.checklist?.length && <TaskChecklist task={t} render={checklistPreview} />}
                  {relatedChip(t)}
                </div>
              </td>
              <td role="cell" className={`@max-[54rem]/task-list:flex @max-[54rem]/task-list:flex-wrap @max-[54rem]/task-list:items-baseline @max-[54rem]/task-list:gap-x-1 @min-[54rem]/task-list:px-3 ${cellY}`}>
                <div aria-hidden="true" className="mb-1 text-slate-500 @min-[54rem]/task-list:hidden">الأولوية</div>
                <Badge variant={priorityVariant(t.priority)} size="sm">
                  {priorityLabel(t.priority)}
                </Badge>
              </td>
              {optionalColumns.includes('assignee') && <td role="cell" data-task-column="assignee" className={`min-w-0 @min-[54rem]/task-list:min-w-27 @min-[54rem]/task-list:px-3 ${cellY} text-slate-700 wrap-anywhere`}>
                <div className="sr-only @min-[54rem]/task-list:hidden">المسؤول المكلف</div>
                <span className="flex items-center gap-1">
                  <UserRound className="shrink-0 text-slate-500 @min-[54rem]/task-list:hidden" size={14} aria-hidden="true" />
                  <bdi className="line-clamp-2 font-semibold" title={assigneeOf(t)}>{assigneeOf(t)}</bdi>
                </span>
              </td>}
              {optionalColumns.includes('due') && <td role="cell" data-task-column="due" className={`@max-[54rem]/task-list:col-span-2 @max-[54rem]/task-list:flex @max-[54rem]/task-list:flex-wrap @max-[54rem]/task-list:gap-x-2 @min-[54rem]/task-list:px-3 ${cellY} tabular-nums text-slate-600`}>
                <div aria-hidden="true" className="text-slate-500 @min-[54rem]/task-list:hidden">تاريخ الاستحقاق</div>
                <div className="flex flex-wrap items-center gap-1">
                  {t.dueDate ? <time dateTime={t.dueDate} className={'flex flex-wrap gap-x-1.5 ' + (taskOverdueMs(t, now) ? 'text-amber-800 font-semibold' : '')}>
                    <GregorianDateReadback value={toLocalInputValue(t.dueDate)} />
                    <bdi className="whitespace-nowrap">{new Date(t.dueDate).toLocaleTimeString(appLocale(), { ...zoneOptions(), timeStyle: 'short' })}</bdi>
                  </time> : '—'}
                  <OverdueBadge task={t} now={now} />
                </div>
                <TaskExecution task={t} now={now} />
              </td>}
              <td role="cell" data-task-column="status" className={`min-w-0 @min-[54rem]/task-list:px-3 ${cellY}`}>
                <div aria-hidden="true" className="mb-1 text-slate-500 @min-[54rem]/task-list:hidden">الحالة</div>
                {movementControl(t)}
              </td>
              <td role="cell" className={`@max-[54rem]/task-list:self-end @min-[54rem]/task-list:px-4 ${cellY} text-center`}>
                <div className="flex items-center justify-end @min-[54rem]/task-list:justify-center gap-1">
                  <button
                    type="button"
                    onClick={() => onSelectTask(t.id)}
                    aria-label={`التفاصيل والتسليم: ${t.title}`}
                    title="التفاصيل والتسليم"
                    className="min-h-11 px-2.5 inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 hover:bg-blue-50 hover:border-blue-200 hover:text-blue-700 text-xs font-bold text-slate-700"
                  >
                    <PanelLeftOpen className="w-3.5 h-3.5" aria-hidden="true" />
                    <span className="task-details-caption hidden xl:inline">التفاصيل والتسليم</span>
                  </button>
                  {canManage(t) && (
                    <button
                      type="button"
                      onClick={() => onEditTask(t)}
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
                      onClick={() => void onDeleteTask(t)}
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
      </SizedTable>
      </div>
      {!focusId && <TaskResultsPager {...taskListPage} pageSize={pageSize} onPageSize={onPageSize} canLoadMore={canLoadMore}
        onLoadMore={() => searchQuery.trim() ? dataStore.loadMoreSearchCollection('tasks', searchQuery) : dataStore.loadMoreCollection('tasks')} />}
    </div>
  );
};

function TaskChecklist({ task, render }: { task: EditorialTask; render: TaskListTableProps['checklistPreview'] }) {
  const [expanded, setExpanded] = useState(false);
  const listId = React.useId();
  const items = task.checklist ?? [];
  const count = items.filter(item => item.done).length;
  return <>
    <button type="button" aria-expanded={expanded} aria-controls={listId}
      aria-label={`قائمة التحقق، أُنجز ${count} من ${items.length}`}
      onClick={() => setExpanded(value => !value)}
      className="col-start-2 row-start-1 row-span-2 inline-flex min-h-11 items-center gap-1 rounded-lg bg-blue-50 px-1.5 text-xs font-semibold text-blue-800 hover:bg-blue-100 @min-[54rem]/task-list:min-h-9 pointer-coarse:min-h-11!">
      <ListChecks size={16} aria-hidden="true" />
      <bdi dir="ltr" className="tabular-nums">{count} / {items.length}</bdi>
      <ChevronDown aria-hidden="true" size={14} className={expanded ? 'rotate-180' : ''} />
    </button>
    <div className="col-span-full" id={listId} hidden={!expanded}>{expanded && render(task, true)}</div>
  </>;
}
