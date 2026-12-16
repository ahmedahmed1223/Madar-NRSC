import { useState, type ReactNode } from 'react';
import { Clock, ExternalLink, PanelLeftOpen } from 'lucide-react';
import { Badge } from '../common/Badge';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { canOpenWorkTarget } from '../../services/taskBoard';
import { buildUnifiedWorkItems, orderUnifiedWork, type UnifiedWorkEnabledModules, type UnifiedWorkItem, type UnifiedWorkSource } from '../../services/unifiedWorkInbox';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { arabicDate } from '../../shared/dates';
import { canClaimStep, stepTypesOf } from '../../shared/productionCards';
import type { EditorialTask, SystemSettings, User } from '../../types';
import { TaskResultsPager, useTaskResultsPage, type TaskPageSize } from './TaskResultsPager';
import type { TaskSort } from './taskUiHelpers';

interface Props {
  currentUser: User;
  actorDeptId?: string;
  now: number;
  settings: SystemSettings;
  enabledModules: UnifiedWorkEnabledModules;
  assignedOnly: boolean;
  tasks: EditorialTask[];
  searchQuery: string;
  sort: TaskSort;
  filter: (item: UnifiedWorkItem) => boolean;
  filterKey: string;
  source: 'ALL' | UnifiedWorkSource;
  onSource: (value: 'ALL' | UnifiedWorkSource) => void;
  pageSize: TaskPageSize;
  onPageSize: (value: TaskPageSize) => void;
  onSelectTask: (taskId: string) => void;
  onOpenTeamTasks?: () => void;
  taskContext: (task: EditorialTask) => ReactNode;
  onOpenLink?: (path: string) => void;
}

const sources = [
  ['TASK', 'مهام', 'tasks'],
  ['CARD_STEP', 'خطوات التكليفات', 'assignments'],
  ['REQUEST', 'طلبات الأقسام', 'requests'],
  ['PERSONAL_TASK', 'المهام الشخصية', 'personalTasks'],
] as const;

export function UnifiedWorkInboxView({
  currentUser, actorDeptId, now, settings, enabledModules, assignedOnly, tasks, searchQuery, sort, filter, filterKey,
  source, onSource, pageSize, onPageSize, onSelectTask, onOpenTeamTasks, taskContext, onOpenLink,
}: Props) {
  const safeCardActor = () => {
    try { return apiService.cardActor(undefined, true); }
    catch { return null; }
  };
  const cardActor = enabledModules.assignments ? safeCardActor() : null;
  const query = searchQuery.trim();
  const tasksById = new Map(tasks.map(task => [task.id, task]));
  const items = buildUnifiedWorkItems({
    userId: currentUser.id, userName: currentUser.fullName, departmentId: actorDeptId, now, enabledModules, assignedOnly, tasks,
    assigneeNames: new Map(apiService.getUsers().map(user => [user.id, user.fullName])),
    cards: enabledModules.assignments ? apiService.getCards() : [],
    stepTypes: stepTypesOf(settings),
    canClaimStepFn: cardActor ? step => canClaimStep(step, cardActor) : undefined,
    requests: enabledModules.requests ? apiService.getRequests() : [],
    personalTasks: enabledModules.personalTasks ? apiService.getPersonalTasks() : [],
    searchQuery: query,
  }).filter(filter);
  const counts = new Map<UnifiedWorkSource, number>();
  for (const item of items) counts.set(item.source, (counts.get(item.source) ?? 0) + 1);
  const selected = sources.some(([kind, , module]) => kind === source && enabledModules[module]) ? source : 'ALL';
  const rows = orderUnifiedWork(selected === 'ALL' ? items : items.filter(item => item.source === selected), sort);
  const [grouped, setGrouped] = useState(false);
  const groups = new Map<string, UnifiedWorkItem[]>();
  for (const row of rows) {
    const key = grouped && row.origin ? 'origin:' + row.origin.key : row.key;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(row);
  }
  const page = useTaskResultsPage([...groups.values()], pageSize, JSON.stringify([filterKey, selected, grouped]));
  const searchMore = enabledModules.tasks && (selected === 'ALL' || selected === 'TASK') && (query
    ? dataStore.collectionSearchHasMore('tasks', query)
    : dataStore.collectionHasMore('tasks'));
  const otherCollections = [
    ['productionCards', enabledModules.assignments && (selected === 'ALL' || selected === 'CARD_STEP')],
    ['requests', enabledModules.requests && (selected === 'ALL' || selected === 'REQUEST')],
    ['personalTasks', enabledModules.personalTasks && (selected === 'ALL' || selected === 'PERSONAL_TASK')],
  ] as const;
  const otherMore = otherCollections.filter(([collection, active]) => active && dataStore.collectionHasMore(collection));
  const pills: ['ALL' | UnifiedWorkSource, string, number][] = [
    ['ALL', 'الكل', items.length],
    ...sources.flatMap(([kind, label, module]): [UnifiedWorkSource, string, number][] =>
      enabledModules[module] ? [[kind, label, counts.get(kind) ?? 0]] : []),
  ];

  return <section aria-label="صندوق العمل الموحّد" className="grid min-w-0 gap-3">
    <div className="workspace-actions flex flex-wrap items-center gap-2" role="group" aria-label="نوع العمل في العرض الموحّد">
      <button type="button" aria-pressed={grouped} className="min-h-11 rounded-lg border px-3 text-xs font-bold aria-pressed:bg-blue-100" onClick={() => setGrouped(value => !value)}>تجميع حسب المادة</button>
      {pills.map(([kind, label, count]) => <button key={kind} type="button" aria-pressed={selected === kind}
        onClick={() => onSource(kind)}
        className={'min-h-11 rounded-lg border px-3 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 ' +
          (selected === kind ? 'border-blue-400 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-700 hover:bg-slate-50')}>
        {label} <bdi className="tabular-nums">({count})</bdi>
      </button>)}
    </div>
    <div className="min-w-0 overflow-hidden rounded-xl border border-slate-200 bg-white">
      {page.total === 0 ? <div className="workspace-actions space-y-2 px-4 py-4">
        <p role="status" className="text-sm text-slate-700">
          {query || selected !== 'ALL' ? 'لا نتائج تطابق البحث أو نوع العمل المحدد.' : 'لا أعمال مفتوحة لك ضمن التصفية الحالية.'}
        </p>
        {onOpenTeamTasks && <button type="button" onClick={onOpenTeamTasks}
          className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-300 px-3 text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600">
          عرض قائمة مهام الفريق
        </button>}
      </div> : <ul aria-label="نتائج صندوق العمل الموحّد" className="divide-y divide-slate-200">
        {page.items.flatMap(group => group.map((item, index) => {
          const task = item.taskId ? tasksById.get(item.taskId) : undefined;
          const canOpen = Boolean(item.taskId || onOpenLink && canOpenWorkTarget(currentUser, item.path));
          const open = () => {
            if (item.taskId) onSelectTask(item.taskId);
            else if (canOpen) onOpenLink?.(item.path);
          };
          return <li key={item.key} className="grid min-w-0 gap-2 px-4 py-3 hover:bg-slate-50/70 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
            {grouped && item.origin && index === 0 && <h3 className="col-span-full break-words font-bold text-blue-900">{item.origin.title} · {group.length} بنود</h3>}
            <div className="min-w-0 space-y-1">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="rounded-md bg-slate-100 px-2 py-0.5 text-xs font-semibold text-slate-700">{item.sourceLabel}</span>
                {item.urgent && <Badge variant="danger" size="sm">عاجل</Badge>}
                {item.overdue && <Badge variant="warning" size="sm">متأخرة</Badge>}
                <span className={item.blocked ? 'text-xs font-semibold text-rose-800' : 'text-xs font-semibold text-slate-700'}>{item.statusLabel}</span>
              </div>
              <p dir="auto" className="font-semibold [overflow-wrap:anywhere]">{item.title}</p>
              {item.assigneeName && <p className="text-xs text-slate-600">المكلّف <bdi>{item.assigneeName}</bdi></p>}
              {item.subtitle && <p dir="auto" className="line-clamp-1 text-xs text-slate-600">{item.subtitle}</p>}
              {task && taskContext(task)}
            </div>
            <div className="flex flex-wrap items-center justify-between gap-2 sm:justify-end">
              {item.dueAt && Number.isFinite(Date.parse(item.dueAt)) && <span className={'flex items-center gap-1 text-xs tabular-nums ' + (item.overdue ? 'font-semibold text-amber-800' : 'text-slate-600')}>
                <Clock size={15} aria-hidden="true" />
                <bdi>{item.dueAt.length === 10 ? arabicDate(item.dueAt) : new Date(item.dueAt).toLocaleString(appLocale(),
                  { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}</bdi>
              </span>}
              {canOpen && <button type="button" onClick={open} aria-label={'فتح ' + item.title}
                className="inline-flex min-h-11 items-center gap-1 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700 hover:bg-blue-50 hover:text-blue-800 focus-visible:outline-2 focus-visible:outline-blue-600">
                {item.taskId ? <PanelLeftOpen size={15} aria-hidden="true" /> : <ExternalLink size={15} aria-hidden="true" />}فتح
              </button>}
            </div>
          </li>;
        }))}
      </ul>}
      {(page.total > 0 || searchMore || otherMore.length > 0) && <TaskResultsPager {...page} pageSize={pageSize} onPageSize={onPageSize} canLoadMore={searchMore || otherMore.length > 0}
        onLoadMore={() => Promise.all([
          ...(searchMore ? [query ? dataStore.loadMoreSearchCollection('tasks', query) : dataStore.loadMoreCollection('tasks')] : []),
          ...otherMore.map(([collection]) => dataStore.loadMoreCollection(collection)),
        ])} />}
    </div>
  </section>;
}
