import React from 'react';
import { Clock, PanelLeftOpen, User as UserIcon } from 'lucide-react';
import { Badge } from '../common/Badge';
import { explicitTaskOrder, OverdueBadge, priorityVariant, type TaskSort } from './taskUiHelpers';
import { bucketTasksForTimeline } from '../../services/taskBoard';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { priorityLabel } from '../../shared/labels';
import type { EditorialTask } from '../../types';

interface TaskTimelineViewProps {
  filteredTasks: EditorialTask[];
  now: number;
  sort: TaskSort;
  defaultTimezone?: string;
  assigneeOf: (task: EditorialTask) => string;
  categoryBadge: (task: EditorialTask) => React.ReactNode;
  movementControl: (task: EditorialTask) => React.ReactNode;
  onSelectTask: (taskId: string) => void;
}

export const TaskTimelineView: React.FC<TaskTimelineViewProps> = ({
  filteredTasks,
  now,
  sort,
  defaultTimezone,
  assigneeOf,
  categoryBadge,
  movementControl,
  onSelectTask,
}) => {
  const timelineBuckets = bucketTasksForTimeline(filteredTasks, now, defaultTimezone);
  if (sort !== 'FOLLOW_UP') for (const bucket of timelineBuckets) bucket.tasks.sort((left, right) => explicitTaskOrder(sort, left, right));

  return (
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
                          onClick={() => onSelectTask(t.id)}
                          className="text-right text-xs font-bold text-slate-900 hover:text-blue-700 hover:underline"
                        >
                          <bdi dir="auto" className="[overflow-wrap:anywhere]">{t.title}</bdi>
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
                        onClick={() => onSelectTask(t.id)}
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
  );
};
