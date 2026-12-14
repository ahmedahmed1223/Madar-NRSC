import { ChartColumn, FilePlus2, History, type LucideIcon } from 'lucide-react';
import { useId, type ReactNode } from 'react';

export type WorkLogTab = 'primary' | 'history' | 'report';

const tabs: { id: WorkLogTab; title: string; icon: LucideIcon }[] = [
  { id: 'primary', icon: FilePlus2, title: 'إضافة إنجاز' },
  { id: 'history', icon: History, title: 'الإنجازات السابقة' },
  { id: 'report', icon: ChartColumn, title: 'تقرير إنجازي' },
];

export function WorkLogTabs({ label, active, change, children }: {
  label: string; active: WorkLogTab; change: (tab: WorkLogTab) => void; children: ReactNode;
}) {
  const id = useId();
  return <>
    <div role="tablist" aria-label={label} className="workspace-actions grid grid-cols-[1fr_1.25fr_1fr] gap-1 rounded-xl sm:grid-cols-3 border border-slate-200 bg-slate-100 p-1 sm:w-fit">
      {tabs.map((tab, index) => <button key={tab.id} type="button" role="tab" id={id + '-' + tab.id}
        aria-controls={id + '-panel-' + tab.id} aria-selected={active === tab.id} tabIndex={active === tab.id ? 0 : -1}
        onClick={() => change(tab.id)} onKeyDown={event => {
          const nextIndex = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1
            : event.key === 'ArrowLeft' ? (index + 1) % tabs.length
              : event.key === 'ArrowRight' ? (index + tabs.length - 1) % tabs.length : undefined;
          if (nextIndex === undefined) return;
          event.preventDefault();
          const next = tabs[nextIndex].id;
          change(next);
          document.getElementById(id + '-' + next)?.focus();
        }}
        className={'flex min-h-11 min-w-0 flex-col items-center justify-center gap-1 rounded-lg px-1 py-1.5 motion-safe:transition-colors sm:flex-row sm:gap-2 text-xs font-bold leading-normal focus-visible:ring-2 focus-visible:ring-blue-600 sm:px-4 sm:text-sm ' +
          (active === tab.id ? 'bg-blue-600 text-white' : 'text-slate-700 hover:bg-white')}>
        <tab.icon size={16} aria-hidden="true" className="shrink-0" />
        {tab.title}
      </button>)}
    </div>
    {tabs.map(tab => <div key={tab.id} id={id + '-panel-' + tab.id} role="tabpanel" tabIndex={0}
      aria-labelledby={id + '-' + tab.id} hidden={active !== tab.id}
      className={active === tab.id ? 'grid min-w-0 gap-4' : undefined}>
      {active === tab.id && children}
    </div>)}
  </>;
}
