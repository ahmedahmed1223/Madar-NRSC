import { useRef } from 'react';
import { CalendarDays, Layers, ListChecks } from 'lucide-react';
import { useUiStyle } from '../../hooks/useUiStyle';

export type BulletinWorkspaceTab = 'DAY' | 'WORK' | 'FORMATS';
const tabs = [
  { id: 'DAY', label: 'نشرات اليوم', hint: 'موعد البث والرانداون', icon: CalendarDays },
  { id: 'WORK', label: 'مساحة العمل', hint: 'المراجعات والتكليفات', icon: ListChecks },
  { id: 'FORMATS', label: 'القوالب والجدولة', hint: 'قوالب الإنشاء المتكرر', icon: Layers },
] as const;

export function BulletinWorkspaceTabs({ selected, onChange }: {
  selected: BulletinWorkspaceTab; onChange: (tab: BulletinWorkspaceTab) => void;
}) {
  const buttons = useRef<Array<HTMLButtonElement | null>>([]);
  const { isClassic } = useUiStyle();
  return (
    <div role="tablist" aria-label="أقسام النشرات"
      className={isClassic
        ? 'grid min-w-0 grid-cols-3 gap-1.5 rounded-xl border border-slate-200 bg-white p-1.5 sm:gap-2 sm:p-2'
        : 'inline-flex w-full sm:w-auto max-w-full min-w-0 flex-wrap gap-1 rounded-2xl border border-slate-200/90 bg-white p-1.5 shadow-2xs'}>
      {tabs.map(({ id, label, hint, icon: Icon }, index) => (
        <button type="button" role="tab" id={'bulletin-tab-' + id} key={id}
          aria-selected={id === selected} aria-controls="bulletin-workspace-panel" aria-labelledby={'bulletin-label-' + id}
          tabIndex={id === selected ? 0 : -1} ref={node => { buttons.current[index] = node; }}
          onClick={() => onChange(id)}
          onKeyDown={event => {
            const size = tabs.length;
            const next = event.key === 'ArrowLeft' ? (index + 1) % size : event.key === 'ArrowRight' ? (index + size - 1) % size
              : event.key === 'Home' ? 0 : event.key === 'End' ? size - 1 : null;
            if (next === null) return;
            event.preventDefault();
            buttons.current[next]?.focus();
            onChange(tabs[next].id);
          }}
          className={isClassic
            ? 'flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-lg border border-transparent p-1.5 text-center text-slate-800 hover:bg-slate-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 aria-selected:border-blue-300 aria-selected:bg-blue-50 aria-selected:text-blue-800 sm:min-h-[4.25rem] sm:flex-row sm:justify-start sm:gap-3 sm:px-4 sm:text-start'
            : 'group flex flex-auto sm:flex-initial min-h-11 min-w-0 items-center justify-center sm:justify-start gap-2 rounded-xl px-2.5 sm:px-3.5 py-2 text-start text-slate-700 transition-colors hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 aria-selected:bg-blue-600 aria-selected:text-white aria-selected:shadow-2xs'}>
          <Icon size={17} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex items-center gap-1.5">
            <span id={'bulletin-label-' + id} className="block break-words text-xs font-bold leading-snug sm:whitespace-nowrap sm:text-sm">{label}</span>
            <span aria-hidden className={isClassic
              ? 'mt-0.5 hidden text-xs sm:block'
              : 'hidden text-2xs font-medium text-slate-500 group-aria-selected:text-white/85 md:inline whitespace-nowrap'}>
              {isClassic ? hint : `· ${hint}`}
            </span>
          </span>
        </button>
      ))}
    </div>
  );
}
