import { ClipboardList, Files, Newspaper, X } from 'lucide-react';
import { workspaceRecordKey, type WorkspaceRecord } from '../../services/workspaceRecords';

type VisibleRecord = WorkspaceRecord & { title: string; draft?: boolean };

export function WorkspaceRecordTabs({ records, active, checking, onOpen, onClose, onNews, onTasks }: {
  records: VisibleRecord[];
  active?: string;
  checking: boolean;
  onOpen: (ref: WorkspaceRecord) => void;
  onClose: (ref: WorkspaceRecord) => void;
  onNews?: () => void;
  onTasks?: () => void;
}) {
  return (
    <nav aria-label="تبويبات مساحة العمل" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 border-b border-slate-300 bg-slate-100 px-4 py-1.5 sm:px-6">
      <div className="flex shrink-0 items-center gap-2 text-sm font-bold text-slate-800">
        <Files className="size-4 text-blue-700" aria-hidden="true" />
        تبويبات مساحة العمل
      </div>
      {records.length ? (
        <ul className="flex min-w-0 basis-full items-center gap-1.5 overflow-x-auto pb-1 sm:basis-0 sm:flex-1">
          {records.map(ref => {
            const id = workspaceRecordKey(ref);
            const selected = active === id;
            const Icon = ref.kind === 'news' ? Newspaper : ClipboardList;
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
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 text-sm text-slate-700">
          <span role="status">{checking ? 'جارٍ التحقق من التبويبات المحفوظة…' : 'تظهر هنا الأخبار والمهام التي تفتحها.'}</span>
          {onNews && <button type="button" className="min-h-11 px-1 font-semibold text-blue-700 hover:underline" onClick={onNews}>فتح الأخبار</button>}
          {onTasks && <button type="button" className="min-h-11 px-1 font-semibold text-blue-700 hover:underline" onClick={onTasks}>فتح المهام</button>}
        </div>
      )}
    </nav>
  );
}
