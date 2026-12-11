import { CalendarDays, ClipboardList, Clapperboard, Files, ListVideo, Newspaper, PanelsTopLeft, Route, X } from 'lucide-react';
import { workspaceRecordKey, type WorkspaceRecord } from '../../services/workspaceRecords';

const recordIcons = { news: Newspaper, task: ClipboardList, story: Route, program: Clapperboard, episode: ListVideo,
  bulletin: CalendarDays, card: PanelsTopLeft } satisfies Record<WorkspaceRecord['kind'], typeof Newspaper>;

type VisibleRecord = WorkspaceRecord & { title: string; draft?: boolean };

export function WorkspaceRecordTabs({ records, active, checking, mobileOpen, onToggleMobile, onOpen, onClose, onNews, onTasks }: {
  records: VisibleRecord[];
  active?: string;
  checking: boolean;
  mobileOpen: boolean;
  onToggleMobile: () => void;
  onOpen: (ref: WorkspaceRecord) => void;
  onClose: (ref: WorkspaceRecord) => void;
  onNews?: () => void;
  onTasks?: () => void;
}) {
  return (
    <nav id="workspace-records" aria-label="تبويبات مساحة العمل" tabIndex={-1}
      className={(mobileOpen ? 'flex' : 'hidden sm:[@media(min-height:500px)]:flex') + ' min-w-0 shrink-0 items-center gap-2 border-b border-slate-300 bg-slate-100 px-3 py-1 sm:h-14 sm:gap-3 sm:px-6'}
      onKeyDown={event => { if (event.key === 'Escape' && mobileOpen && !window.matchMedia('(min-width: 640px) and (min-height: 500px)').matches) onToggleMobile(); }}>
      <div className="flex min-w-0 shrink-0 items-center gap-1.5 text-xs font-bold text-slate-800 sm:text-sm">
        <Files className="size-4 text-blue-700" aria-hidden="true" />
        <span className={records.length ? 'sr-only sm:not-sr-only' : ''}>تبويبات مساحة العمل</span>
      </div>
      {records.length ? (
        <ul className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-0.5 py-0.5">
          {records.map(ref => {
            const id = workspaceRecordKey(ref);
            const selected = active === id;
            const Icon = recordIcons[ref.kind];
            return (
              <li key={id} className={`flex min-w-0 max-w-full shrink-0 items-center rounded-lg border ${selected ? 'border-blue-400 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-800'}`}>
                <button type="button" onClick={() => onOpen(ref)} aria-label={ref.title} aria-current={selected ? 'page' : undefined}
                  title={ref.title} className="flex min-h-11 min-w-0 max-w-52 items-center gap-2 rounded-s-lg px-2.5 text-sm font-semibold hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600 sm:max-w-64">
                  <Icon className="size-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{ref.title}</span>
                  {ref.draft && <span className="shrink-0 text-xs text-amber-800" title="مسودة محلية">مسودة</span>}
                </button>
                <button type="button" onClick={() => onClose(ref)} aria-label={`إغلاق تبويب ${ref.title}`} title="إغلاق التبويب"
                  className="grid size-11 shrink-0 place-items-center rounded-e-lg text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-blue-600">
                  <X className="size-4" aria-hidden="true" />
                </button>
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-700 sm:text-sm">
          <span role="status" className="sr-only lg:not-sr-only">{checking ? 'جارٍ التحقق من التبويبات المحفوظة…' : 'تظهر هنا سجلات العمل التي تفتحها.'}</span>
          {onNews && <button type="button" aria-label="فتح الأخبار" title="فتح الأخبار" onClick={onNews}
            className="inline-flex size-11 shrink-0 items-center justify-center gap-1 rounded-lg text-blue-700 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600 sm:w-auto sm:px-2">
            <Newspaper size={16} aria-hidden="true" /><span className="hidden sm:inline">الأخبار</span>
          </button>}
          {onTasks && <button type="button" aria-label="فتح المهام" title="فتح المهام" onClick={onTasks}
            className="inline-flex size-11 shrink-0 items-center justify-center gap-1 rounded-lg text-blue-700 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600 sm:w-auto sm:px-2">
            <ClipboardList size={16} aria-hidden="true" /><span className="hidden sm:inline">المهام</span>
          </button>}
        </div>
      )}
      {mobileOpen && <button type="button" onClick={onToggleMobile} aria-label="طي تبويبات مساحة العمل" title="طي التبويبات"
        className="ms-auto grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-blue-600 sm:[@media(min-height:500px)]:hidden">
        <X size={16} aria-hidden="true" />
      </button>}
    </nav>
  );
}
