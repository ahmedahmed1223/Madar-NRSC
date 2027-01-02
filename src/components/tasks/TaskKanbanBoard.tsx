import React, { useState } from 'react';
import { ChevronDown, Clock, Plus, Edit2, PanelLeftOpen, Paperclip, Trash2, User as UserIcon } from 'lucide-react';
import { Badge } from '../common/Badge';
import { ShowMore } from '../common/ShowMore';
import { SortableItem, SortableList, SortableScope } from '../dnd/Sortable';
import { OverdueBadge, TaskExecution, compareForBoard, explicitTaskOrder, type TaskSort, priorityVariant } from './taskUiHelpers';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { notify } from '../../services/notify';
import { TASK_BOARD_COLUMNS } from '../../services/taskBoard';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { priorityLabel, statusLabel } from '../../shared/labels';
import { isTaskClosed, normalizeTaskStatus, taskOverdueMs } from '../../shared/taskWorkflow';
import type { ProjectColumn } from '../../shared/workProjects';
import type { EditorialTask, TaskStatus } from '../../types';

interface TaskKanbanBoardProps {
  projectColumns?: ProjectColumn[];
  onAdd?:(column:ProjectColumn)=>void;onProjectReorder?:(taskId:string,index:number)=>Promise<void>;
  bounded?: boolean;
  tasks: EditorialTask[];
  filteredTasks: EditorialTask[];
  focusId?: string | null;
  now: number;
  searchQuery: string;
  showCancelled: boolean;
  sort: TaskSort;
  onToggleShowCancelled: () => void;
  canMove: (task: EditorialTask) => boolean;
  canManage: (task: EditorialTask) => boolean;
  pending: (task: EditorialTask) => boolean;
  optionsFor: (task: EditorialTask, includeCurrent?: boolean) => { value: TaskStatus; label: string }[];
  assigneeOf: (task: EditorialTask) => string;
  categoryBadge: (task: EditorialTask) => React.ReactNode;
  checklistPreview: (task: EditorialTask) => React.ReactNode;
  relatedChip: (task: EditorialTask) => React.ReactNode;
  movementControl: (task: EditorialTask) => React.ReactNode;
  onQuickStatusChange: (task: EditorialTask, nextStatus: TaskStatus) => Promise<boolean>;
  onSelectTask: (taskId: string) => void;
  onEditTask: (task: EditorialTask) => void;
  onDeleteTask: (task: EditorialTask) => void | Promise<void>;
}

export const TaskKanbanBoard: React.FC<TaskKanbanBoardProps> = ({
  projectColumns,onAdd,onProjectReorder,bounded=false,
  tasks,
  filteredTasks,
  focusId,
  now,
  searchQuery,
  showCancelled,
  sort,
  onToggleShowCancelled,
  canMove,
  canManage,
  pending,
  optionsFor,
  assigneeOf,
  categoryBadge,
  checklistPreview,
  relatedChip,
  movementControl,
  onQuickStatusChange,
  onSelectTask,
  onEditTask,
  onDeleteTask,
}) => {
  // Each kanban column draws a page at a time: years of finished tasks would otherwise fill the board.
  const [columnLimits, setColumnLimits] = useState<Record<string, number>>({});
  const columnLimit = (status: string) => columnLimits[status] ?? 30;
  const columns = projectColumns ? projectColumns.map(column=>({...TASK_BOARD_COLUMNS.find(c=>c.status===column.status)!,label:column.label})) : TASK_BOARD_COLUMNS;
  const isFinished = (s: TaskStatus) => isTaskClosed(s);
  const focusRing = (id: string) => (focusId === id ? 'ring-2 ring-blue-500 ring-offset-2' : '');

  const renderCard = (t: EditorialTask, colStatus: TaskStatus) => (
    <SortableItem
      key={t.id}
      id={t.id}
      container={`col:${colStatus}`}
      label={t.title}
      disabled={(!onProjectReorder && (!canMove(t) || !optionsFor(t).length)) || pending(t)}
      data-task-id={t.id}
      tabIndex={-1}
      className={`bg-white p-3.5 rounded-xl border border-slate-200 shadow-2xs hover:shadow-md transition-all space-y-2.5 outline-hidden ${focusRing(t.id)}`}
    >
      {({ handle }) => (
        <>
          <div className="flex items-start justify-between gap-2">
            {handle}
            <div className="flex flex-wrap items-center gap-1">
              <Badge variant={priorityVariant(t.priority)} size="sm">
                {priorityLabel(t.priority)}
              </Badge>
              {categoryBadge(t)}
            </div>
            <div className="flex items-center gap-1">
              {canManage(t) && (
                <button
                  type="button"
                  onClick={() => onEditTask(t)}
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
                  onClick={() => void onDeleteTask(t)}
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
            onClick={() => onSelectTask(t.id)}
            className="text-right text-xs font-bold text-slate-800 hover:text-blue-700 leading-snug w-full focus-visible:outline-2 focus-visible:outline-blue-500 rounded"
          >
            <bdi dir="auto" className="[overflow-wrap:anywhere]">{t.title}</bdi>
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
            onClick={() => onSelectTask(t.id)}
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
    <SortableScope
      onDrop={async ({ id, from, to, index }) => {
        if (from === to) return onProjectReorder?.(id,index);
        if (!to.startsWith('col:')) return;
        const task = tasks.find((x) => x.id === id);
        const next = to.slice(4) as TaskStatus;
        if (!task || !canMove(task) || !await onQuickStatusChange(task, next)) return;
        const previous = normalizeTaskStatus(task.status);
        const savedTask = apiService.getTasks().find(item => item.id === id && normalizeTaskStatus(item.status) === next);
        const canUndo = savedTask && optionsFor(savedTask).some(option => option.value === previous);
        notify({
          type: 'success',
          message: `نُقلت «${task.title}» إلى ${statusLabel(next, 'task')}`,
          action: canUndo ? { label: 'تراجع', run: () => { void onQuickStatusChange(savedTask, previous); } } : undefined,
        });
      }}
    >
      <div data-sortable-horizontal={projectColumns?'true':undefined} className={projectColumns?'flex min-w-0 max-w-full gap-3 overflow-x-auto pb-3':'grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-4'}>
        {columns.filter((col) => !col.collapsible).map((col) => {
          // Open columns lead with what is urgent and due first; finished work shows the latest first.
          const colTasks = filteredTasks.filter((t) => t.status === col.status).sort((a, b) => projectColumns ? 0 : explicitTaskOrder(sort, a, b) || compareForBoard(a, b, isFinished(col.status)));

          return (
            <SortableList
              key={col.status}
              id={`col:${col.status}`}
              aria-label={col.label}
              className={'bg-slate-50/80 rounded-2xl p-3 border border-slate-200 flex flex-col '+(projectColumns?'min-h-72 min-w-[min(90%,16rem)] flex-1':'min-h-[450px]')}
            >
              <div className={`flex items-center justify-between pb-3 mb-3 border-b-2 ${col.color}`}>
                <h3 className="min-w-0 wrap-anywhere text-xs font-bold text-slate-700">{col.label}</h3>
                {onAdd&&<button className="ms-auto me-1 inline-flex size-10 shrink-0 items-center justify-center rounded-lg text-blue-700 hover:bg-blue-100" type="button" title={'إضافة مهمة إلى '+col.label} aria-label={'إضافة مهمة إلى '+col.label} onClick={()=>onAdd({status:normalizeTaskStatus(col.status),label:col.label})}><Plus size={18}/></button>}
                <span className="w-5 h-5 rounded-full bg-white text-slate-700 text-2xs font-bold flex items-center justify-center shadow-2xs font-mono">
                  {colTasks.length}
                </span>
              </div>

              {projectColumns&&!colTasks.length&&<p className="p-3 text-center text-xs text-slate-500">{onAdd?'اسحب مهمة هنا أو أضف مهمة جديدة':'لا مهام في هذه المرحلة'}</p>}
              <div className="space-y-3 flex-1 overflow-y-auto">
                {colTasks.slice(0, columnLimit(col.status)).map((t) => renderCard(t, col.status))}
                <ShowMore
                  remaining={Math.max(0, colTasks.length - columnLimit(col.status)) + (bounded ? 0 : searchQuery.trim()
                    ? Number(dataStore.collectionSearchHasMore('tasks', searchQuery))
                    : Number(dataStore.collectionHasMore('tasks')))}
                  onMore={() => {
                    setColumnLimits((c) => ({ ...c, [col.status]: columnLimit(col.status) + 30 }));
                    if (bounded) return;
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
        const colTasks = filteredTasks.filter((t) => t.status === col.status).sort((a, b) => projectColumns ? 0 : explicitTaskOrder(sort, a, b) || compareForBoard(a, b, true));
        return (
          <section key={col.status} className="mt-4 bg-slate-50/80 rounded-2xl border border-slate-200">
            <button
              type="button"
              onClick={onToggleShowCancelled}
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
                {onAdd&&<button type="button" className="inline-flex min-h-11 items-center gap-1 px-4 text-sm text-blue-700" onClick={()=>onAdd({status:normalizeTaskStatus(col.status),label:col.label})}><Plus size={16}/>إضافة مهمة إلى {col.label}</button>}
                <SortableList
                  id={`col:${col.status}`}
                  aria-label={col.label}
                  className="p-3 pt-0 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 2xl:grid-cols-5 gap-3 min-h-16"
                >
                  {colTasks.length === 0 && <p className="text-2xs text-slate-500 py-2">لا توجد مهام ملغاة.</p>}
                  {colTasks.slice(0, columnLimit(col.status)).map((t) => renderCard(t, col.status))}
                  <ShowMore
                    remaining={Math.max(0, colTasks.length - columnLimit(col.status)) + (bounded ? 0 : searchQuery.trim()
                      ? Number(dataStore.collectionSearchHasMore('tasks', searchQuery))
                      : Number(dataStore.collectionHasMore('tasks')))}
                    onMore={() => {
                      setColumnLimits((c) => ({ ...c, [col.status]: columnLimit(col.status) + 30 }));
                      if (bounded) return;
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
  );
};
