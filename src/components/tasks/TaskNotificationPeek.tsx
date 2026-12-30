import { ChevronDown } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { statusLabel } from '../../shared/labels';
import { dataStore } from '../../services/dataStore';
import { ApiError } from '../../services/http';
import { WorkCreatedAt } from '../common/WorkCreatedAt';

interface View {
  title: string;
  status: string;
  createdAt?: string;
  due: string | null;
  deliverables: number;
}

type PeekState =
  | { kind: 'loading' | 'unavailable' | 'offline' | 'error' }
  | { kind: 'ready'; dbId: string; userId: string; taskId: string; view: View };

const MAX_OPEN_PREVIEW_MS = 10_000;

const quietAction = 'inline-flex min-h-11 items-center gap-1 rounded-md px-2 text-sm font-semibold text-blue-700 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600';

export function TaskNotificationPeek({ taskId, userId, onOpen }: { taskId: string; userId: string; onOpen: () => void }) {
  const [expanded, setExpanded] = useState(false);
  const [state, setState] = useState<PeekState>({ kind: 'loading' });
  const panelId = useId();
  const trigger = useRef<HTMLButtonElement>(null);
  const refresh = useRef<(navigate?: boolean) => void>(() => {});
  const navigate = useRef(onOpen);
  navigate.current = onOpen;

  useEffect(() => {
    if (!expanded) return;
    let current: AbortController | null = null;
    let disconnected = false;
    let expiry: number | undefined;
    const suspend = (kind: 'loading' | 'offline') => {
      current?.abort();
      current = null;
      window.clearTimeout(expiry);
      setState({ kind });
    };
    const load = async (openTarget = false) => {
      suspend('loading');
      const dbId = dataStore.workspaceDatabase(userId);
      if (!dbId || document.visibilityState === 'hidden') {
        setState({ kind: 'unavailable' });
        return;
      }
      if (!navigator.onLine) { suspend('offline'); return; }
      const request = new AbortController();
      current = request;
      try {
        const task = await dataStore.readTaskNotificationReference(userId, taskId, request.signal);
        if (request.signal.aborted || current !== request) return;
        if (!task || dataStore.workspaceDatabase(userId) !== dbId || !task.title?.trim()) {
          setState({ kind: 'unavailable' });
          return;
        }
        const due = task.dueDate && Number.isFinite(Date.parse(task.dueDate)) ? task.dueDate : null;
        setState({ kind: 'ready', dbId, userId, taskId, view: {
          title: task.title,
          status: statusLabel(task.status, 'task'),
          createdAt: task.createdAt,
          due,
          deliverables: Array.isArray(task.deliverables) ? task.deliverables.length : 0,
        } });
        if (openTarget) navigate.current();
        else expiry = window.setTimeout(() => { void load(); }, MAX_OPEN_PREVIEW_MS);
      } catch (error) {
        if (request.signal.aborted || current !== request) return;
        setState({ kind: error instanceof ApiError && [401, 403, 404, 409].includes(error.status) ? 'unavailable' : 'error' });
      }
    };
    refresh.current = openTarget => { void load(openTarget); };
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'storage-warning') { suspend('loading'); setState({ kind: 'unavailable' }); return; }
      // A hidden station move advances the global revision but omits the task row from the feed.
      if (event.type === 'server-revision') { void load(); return; }
      if (event.type === 'data-changed' && event.collections.some(name => name === 'tasks' || name === 'roles' ||
        name === 'users' || name === 'settings')) {
        void load(); // Discard the previous projection immediately; never fall back to the task cache.
      }
      if (event.type === 'sync-status') {
        if (!event.online || event.browserOnline === false) { disconnected = true; suspend('offline'); }
        else if (disconnected) { disconnected = false; void load(); }
      }
    });
    const offline = () => suspend('offline');
    const online = () => { void load(); };
    const visibility = () => { if (document.visibilityState === 'hidden') suspend('loading'); else void load(); };
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    void load();
    return () => {
      current?.abort();
      window.clearTimeout(expiry);
      unsubscribe();
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      refresh.current = () => {};
    };
  }, [expanded, taskId, userId]);

  const current = state.kind === 'ready' && (state.userId !== userId || state.taskId !== taskId ||
    state.dbId !== dataStore.workspaceDatabase(userId)) ? { kind: 'unavailable' as const } : state;
  return <div className="mt-1 min-w-0" onKeyDown={event => {
    if (event.key !== 'Escape' || !expanded) return;
    event.preventDefault();
    event.stopPropagation();
    setExpanded(false);
    trigger.current?.focus();
  }}>
    <button ref={trigger} type="button" className={quietAction} aria-controls={panelId} aria-expanded={expanded}
      onClick={() => { setState({ kind: 'loading' }); setExpanded(value => !value); }}>
      <ChevronDown className={expanded ? 'size-4 rotate-180' : 'size-4'} aria-hidden="true" />
      معاينة المهمة
    </button>
    <section id={panelId} hidden={!expanded} aria-label="معاينة المهمة" className="space-y-2 border-t border-slate-200 px-2 pb-1 pt-2">
      {expanded && current.kind === 'loading' && <div role="status" className="space-y-2 text-sm text-slate-700">
        <div aria-hidden="true" className="h-3 w-28 max-w-full rounded bg-slate-200" />
        <p>جارٍ التحقق من المهمة…</p>
      </div>}
      {expanded && current.kind === 'unavailable' && <p role="status" className="text-sm text-slate-700">معاينة المهمة غير متاحة.</p>}
      {expanded && (current.kind === 'offline' || current.kind === 'error') && <div className="flex flex-wrap items-center justify-between gap-x-2">
        <p role="status" className="text-sm text-slate-700">{current.kind === 'offline' ? 'اتصل بالإنترنت للتحقق من المهمة.' : 'تعذّر تحميل المعاينة.'}</p>
        <button type="button" className={quietAction} onClick={() => refresh.current()}>إعادة المحاولة</button>
      </div>}
      {expanded && current.kind === 'ready' && <>
        <div className="flex max-w-lg flex-wrap items-center justify-between gap-x-2">
          <h4 className="min-w-0 flex-1 break-words text-base font-bold text-slate-900">{current.view.title}</h4>
          <button type="button" className={quietAction + ' shrink-0'} onClick={event => {
            // The fresh access check removes this action. Keep keyboard focus on this
            // notification (and Escape usable) if the task can no longer be opened.
            if (document.activeElement === event.currentTarget) trigger.current?.focus({ preventScroll: true });
            refresh.current(true);
          }}>فتح المهمة</button>
        </div>
        <dl className="grid min-w-0 max-w-sm grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-3 gap-y-2 text-sm">
          <dt className="text-slate-700">الحالة</dt><dd className="break-words font-semibold text-slate-900">{current.view.status}</dd>
          <WorkCreatedAt createdAt={current.view.createdAt} inList />
          <dt className="text-slate-700">موعد التسليم</dt>
          <dd className="break-words text-slate-900">{current.view.due
            ? <time dateTime={current.view.due}>{new Date(current.view.due).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'medium', timeStyle: 'short' })}</time>
            : 'غير محدد'}</dd>
          <dt className="text-slate-700">المخرجات</dt><dd className="text-slate-900">{current.view.deliverables
            ? new Intl.NumberFormat(appLocale()).format(current.view.deliverables) : 'لا توجد مخرجات مسجّلة'}</dd>
        </dl>
      </>}
    </section>
  </div>;
}
