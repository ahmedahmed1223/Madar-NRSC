import { Pin, X } from 'lucide-react';
import { MAX_PINNED_TASK_TABS, type TaskContextReference } from '../../services/taskContextResume';

export function TaskWorkspaceTabs({ items, checking, onOpen, onClose }: {
  items: readonly TaskContextReference[];
  checking?: boolean;
  onOpen: (item: TaskContextReference) => void;
  onClose: (id: string) => void;
}) {
  return <section aria-label="تبويبات العمل المثبّتة" aria-busy={checking}
    className="rounded-xl border border-slate-200 bg-white p-2.5">
    <p className="mb-2 text-xs text-slate-600">تبويبات مثبّتة على هذا المتصفح ({items.length} / {MAX_PINNED_TASK_TABS}). يظهر عنوان المهمة بعد التحقق عند فتحها.</p>
    <ul className="flex flex-wrap gap-1.5">
      {items.map((item, index) => {
        const label = 'تبويب مهمة ' + (index + 1);
        return <li key={item.id} className="flex min-w-0 items-center rounded-lg border border-slate-200">
          <button type="button" disabled={checking} onClick={() => onOpen(item)}
            className="inline-flex min-h-11 min-w-0 items-center gap-1.5 rounded-s-lg px-2 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-700">
            <Pin size={15} aria-hidden="true" className="shrink-0" />{label}
          </button>
          <button type="button" aria-label={'إغلاق ' + label} onClick={() => onClose(item.id)}
            className="grid min-h-11 min-w-11 shrink-0 place-items-center rounded-e-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-blue-700">
            <X size={17} aria-hidden="true" />
          </button>
        </li>;
      })}
    </ul>
  </section>;
}
