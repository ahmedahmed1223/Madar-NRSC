import { useState } from 'react';
import { assignmentLocationLabels } from '../../shared/assignmentLocation';
import { taskAssigneeId } from '../../shared/assignedWork';
import { PRODUCTION_DUTIES, isProductionDuty } from '../../shared/productionDuties';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { navigateTo } from '../../services/uiEvents';
import { RbacService } from '../../services/rbacService';
import { useLiveData } from '../../hooks/useLiveData';
import { appLocale, formatDay, zoneOptions } from '../../shared/dateFormat';
import { departmentName } from '../../shared/departments';
import { statusLabel } from '../../shared/labels';
import { isRequestClosed, requestStatusName } from '../../shared/production';
import { isTaskClosed, normalizeTaskStatus } from '../../shared/taskWorkflow';
import { requestMatchesProduction } from '../../shared/productionRelations';
import type { User } from '../../types';

interface Props {
  entityId: string;
  kind: 'EPISODE' | 'BULLETIN';
  storyIds?: ReadonlySet<string>;
  user: User;
}

function deadline(value?: string) {
  if (!value || !Number.isFinite(Date.parse(value))) return 'بلا موعد';
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return formatDay(value);
  return new Date(value).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' });
}

export function ProductionFollowUp({ entityId, kind, storyIds, user }: Props) {
  const [filter, setFilter] = useState<'open' | 'review' | 'all'>('open');
  useLiveData(['tasks', 'requests', 'users', 'settings']);
  const locations = assignmentLocationLabels(apiService.getSettings());
  const users = new Map(apiService.getUsers().map(member => [member.id, member]));
  const origin = (id?: string) => {
    const member = id && users.get(id);
    return member ? locations.user(member) : '';
  };
  const canOpenTasks = RbacService.canOpenScreen(user, 'tasks');
  const canOpenRequests = RbacService.canOpenScreen(user, 'requests');
  const tasks = canOpenTasks ? apiService.getTasks().filter(task =>
    (task.relatedEntityType === kind && task.relatedEntityId === entityId)
    || (kind === 'BULLETIN' && task.relatedEntityType === 'BULLETIN_STORY' && storyIds?.has(task.relatedEntityId || ''))
  ) : [];
  const requests = canOpenRequests ? apiService.getRequests().filter(request => requestMatchesProduction(request, kind, entityId, storyIds)) : [];
  const rows = [
    ...tasks.map(task => ({
      id: task.id, collection: 'tasks' as const, title: task.title,
      owner: task.assigneeName || task.assignedToName || 'بلا مسؤول محدد',
      duty: isProductionDuty(task.productionDuty) ? PRODUCTION_DUTIES[task.productionDuty] : undefined,
      location: origin(taskAssigneeId(task)), context: task.relatedEntityTitle,
      waitingReview: normalizeTaskStatus(task.status) === 'IN_REVIEW',
      delivered: task.deliverables?.length || 0,
      due: task.dueDate, status: statusLabel(task.status, 'task'),
      closed: isTaskClosed(task.status),
    })),
    ...requests.map(request => ({
      id: request.id, collection: 'requests' as const, title: request.title,
      owner: request.assigneeName || request.addressedToName || departmentName(request.departmentId),
      duty: undefined,
      location: origin(request.assigneeId), context: request.link?.title,
      waitingReview: false,
      delivered: 0,
      due: request.dueAt, status: requestStatusName(request.status), closed: isRequestClosed(request.status),
    })),
  ].sort((left, right) => Number(left.closed) - Number(right.closed) || (left.due || '9999').localeCompare(right.due || '9999'));

  const partial = canOpenTasks && dataStore.collectionHasMore('tasks') || canOpenRequests && dataStore.collectionHasMore('requests');
  if (!rows.length && !partial) return null;
  const pending = rows.filter(row => !row.closed);
  const reviews = pending.filter(row => row.waitingReview);
  const visible = filter === 'open' ? pending : filter === 'review' ? reviews : rows;
  return (
    <details className="rounded-xl border border-slate-200 bg-white px-4 py-3">
      <summary className="cursor-pointer font-bold text-sm text-slate-800">
        متابعة التكليفات والطلبات · {pending.length} قيد المتابعة {partial && '(المحمّلة)'}
      </summary>
      <div role="group" aria-label="تصفية متابعة الإنتاج" className="mt-2 flex flex-wrap gap-1.5">
        {([['open', 'قيد المتابعة'], ['review', `بانتظار المراجعة (${reviews.length})`], ['all', 'الكل']] as const).map(([id, label]) =>
          <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
            className="min-h-11 rounded-lg border border-slate-200 px-2.5 text-xs font-semibold text-slate-700 aria-pressed:border-blue-400 aria-pressed:bg-blue-50 aria-pressed:text-blue-800">
            {label}
          </button>
        )}
      </div>
      {partial && <p className="py-2 text-xs text-slate-600">العدد من السجلات المحمّلة فقط؛ افتح «العناصر المرتبطة» للتحقق على الخادم.</p>}
      {visible.length === 0 && <p role="status" className="py-3 text-sm text-slate-600">{partial ? 'لا توجد أعمال في الجزء المحمّل.' : 'لا توجد أعمال في هذا العرض.'}</p>}
      <ul className="mt-2 divide-y divide-slate-100">
        {visible.map(row => (
          <li key={`${row.collection}/${row.id}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-1 py-2 text-xs text-slate-600">
            <button type="button" className="min-h-11 text-start font-bold text-blue-700 hover:underline" onClick={() => navigateTo.emit(`/${row.collection}/${encodeURIComponent(row.id)}`)}>
              {row.title}
            </button>
            <span>{row.owner}{row.location ? ` · ${row.location}` : ''}</span>
            {row.context && <span className="basis-full text-slate-700">{row.context}</span>}
            {row.delivered > 0 && <span className="tabular-nums">مرفقات التسليم ({row.delivered})</span>}
            {row.duty && <span className="rounded-md bg-blue-50 px-1.5 py-0.5 font-semibold text-blue-800">{row.duty}</span>}
            <span>{deadline(row.due)}</span>
            <span>{dataStore.hasPendingWrite(row.collection, row.id) ? 'بانتظار تأكيد الخادم' : row.waitingReview ? 'بانتظار المراجعة' : row.status}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}
