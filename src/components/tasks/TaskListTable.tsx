import { SelectionCheckbox } from '../common/SelectionCheckbox';
import { TableColumnFilter } from '../common/TableColumnFilter';
import { SizedTable, TableSizeGrip } from '../common/SizedTable';
import { taskAssigneeId } from '../../shared/assignedWork';
import React, { useEffect, useState } from 'react';
import { Edit2, PanelLeftOpen, Paperclip, Trash2 } from 'lucide-react';
import { Badge } from '../common/Badge';
import { TaskResultsPager, useTaskResultsPage, type TaskPageSize } from './TaskResultsPager';
import { OverdueBadge, TaskExecution, cmp, compareForBoard, dueTime, explicitTaskOrder, priorityVariant, type TaskSort } from './taskUiHelpers';
import { dataStore } from '../../services/dataStore';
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
import { priorityLabel } from '../../shared/labels';
import { customFieldsValueError, type TaskCustomFieldDef } from '../../shared/taskCustomization';
import { isTaskClosed, normalizeTaskStatus, taskOverdueMs, type TaskWorkflowRules } from '../../shared/taskWorkflow';
import type { EditorialTask, NewsPriority, TaskStatus, User } from '../../types';

interface TaskListTableProps {
  tasks: EditorialTask[];
  filteredTasks: EditorialTask[];
  focusId?: string | null;
  now: number;
  resetKey: string;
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
  checklistPreview: (task: EditorialTask) => React.ReactNode;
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
  tasks,
  filteredTasks,
  focusId,
  now,
  resetKey,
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
  const [selectedBulkIds, setSelectedBulkIds] = useState<Set<string>>(() => new Set());
  const [bulkStatus, setBulkStatus] = useState<TaskStatus>('IN_PROGRESS');
  const [bulkPriority, setBulkPriority] = useState<NewsPriority>('HIGH');
  const [bulkAssigneeId, setBulkAssigneeId] = useState('');
  const [bulkBusy, setBulkBusy] = useState(false);

  useEffect(() => { setSelectedBulkIds(new Set()); }, [resetKey]);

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
  const visibleListTasks = taskListPage.items;
  const canLoadMore = !focusId && (searchQuery.trim()
    ? dataStore.collectionSearchHasMore('tasks', searchQuery)
    : dataStore.collectionHasMore('tasks'));
  const selectable = (task: EditorialTask) => canAssign && canManage(task) && !pending(task);
  const selectableVisibleTasks = visibleListTasks.filter(selectable);
  const selectableLoadedTasks = filteredTasks.filter(selectable);
  const selectedTargets = selectableLoadedTasks.filter(task => selectedBulkIds.has(task.id));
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

  const runBulkUpdate = async (
    label: string,
    buildPatch: (task: EditorialTask) => Partial<EditorialTask> | null,
  ) => {
    if (bulkBusy) return;
    const targets = selectedTargets;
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

  const handleBulkReassign = async () => {
    const assignee = assignableUsers.find((u) => u.id === bulkAssigneeId);
    if (!assignee || !await confirmDialog({
      title: 'إعادة إسناد المهام', message: `إسناد المهام المحددة إلى «${assignee.fullName}»؟`, confirmLabel: 'إعادة الإسناد',
    })) return;
    void runBulkUpdate('إعادة الإسناد', (task) =>
      (taskAssigneeId(task)) === assignee.id
        ? null
        : { assigneeId: assignee.id, assigneeName: assignee.fullName, assigneeAvatar: assignee.avatarUrl },
    );
  };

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
              className="min-h-9 px-2.5 rounded-lg border border-slate-300 bg-white text-slate-700 hover:bg-slate-50 font-bold disabled:opacity-50"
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
              className="min-h-9 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white font-bold disabled:opacity-50"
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
          <button type="button" disabled={bulkBusy} onClick={() => void removeSelected()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2.5 font-bold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
            <Trash2 size={16} aria-hidden /> حذف المحدد ({selectedTargets.length})
          </button>
        </div>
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
            <th role="columnheader" scope="col" className="py-3 px-3" aria-label="المسؤول المكلف">المسؤول المكلف<TableSizeGrip axis="column" id="assignee" label="المسؤول المكلف" className="lg:@min-[54rem]/task-list:flex" /></th>
            <th role="columnheader" scope="col" className="py-3 px-3" aria-label="تاريخ الاستحقاق">تاريخ الاستحقاق<TableSizeGrip axis="column" id="due" label="تاريخ الاستحقاق" className="lg:@min-[54rem]/task-list:flex" min={112} /></th>
            <th role="columnheader" scope="col" className="py-3 px-3" aria-label="الحالة">الحالة<TableColumnFilter label="حالة المهمة" value={selectedStatus} allLabel="كل الحالات"
              options={TASK_STATUS_OPTIONS} onChange={onStatusChange} className="lg:@min-[54rem]/task-list:inline-flex" />
              <TableSizeGrip axis="column" id="status" label="الحالة" className="lg:@min-[54rem]/task-list:flex" min={112} /></th>
            <th role="columnheader" scope="col" className="py-3 px-4 text-center" aria-label="إجراءات">إجراءات<TableSizeGrip axis="column" id="actions" label="إجراءات" className="lg:@min-[54rem]/task-list:flex" min={132} /></th>
          </tr>
        </thead>
        <tbody role="rowgroup" className="@max-[54rem]/task-list:block divide-y divide-slate-200">
          {filteredTasks.length === 0 && (
            <tr role="row" className="@max-[54rem]/task-list:block">
              <td role="cell" colSpan={canAssign ? 7 : 6} className="@max-[54rem]/task-list:block py-10 px-4 text-center text-slate-500">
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
            <tr role="row" key={t.id} data-task-id={t.id} tabIndex={-1} className={`@max-[54rem]/task-list:grid @max-[54rem]/task-list:grid-cols-2 @max-[54rem]/task-list:gap-x-3 @max-[54rem]/task-list:gap-y-2.5 @max-[54rem]/task-list:p-3 hover:bg-slate-50/70 ${focusId === t.id || selectedBulkIds.has(t.id) ? 'bg-blue-50' : ''}`}>
              {canAssign && (
                <td role="cell" className="@min-[54rem]/task-list:px-3 @min-[54rem]/task-list:py-3 text-center">
                  <SelectionCheckbox label={'تحديد المهمة: ' + t.title} checked={selectedBulkIds.has(t.id)}
                    disabled={!selectable(t) || bulkBusy} onChange={checked => updateSelection([t.id], checked)} />
                </td>
              )}
              <td role="cell" className="min-w-0 @max-[54rem]/task-list:col-span-2 @min-[54rem]/task-list:px-4 @min-[54rem]/task-list:py-3 font-bold text-slate-800 wrap-anywhere">
                <TableSizeGrip axis="row" id={t.id} label={t.title} className="lg:@min-[54rem]/task-list:flex" />
                <div className="space-y-1">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => onSelectTask(t.id)}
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
                    onClick={() => onSelectTask(t.id)}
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
