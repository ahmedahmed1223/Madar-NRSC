import { useRef, type KeyboardEvent, type ReactNode } from 'react';
import { Cloud, FolderTree, HardDrive, Link2 } from 'lucide-react';

const tabs = [
  { id: 'destinations', label: 'الحسابات والوجهات', icon: FolderTree },
  { id: 'retention', label: 'الحفظ والنسخ', icon: HardDrive },
  { id: 'connections', label: 'اتصال الخدمات', icon: Cloud },
  { id: 'links', label: 'روابط الرفع', icon: Link2 },
] as const;
export type StorageTabId = typeof tabs[number]['id'];

const panelIds: Record<StorageTabId, string> = {
  destinations: 'settings-panel-providers',
  retention: 'settings-panel-storage-retention',
  connections: 'settings-panel-storage-connections',
  links: 'settings-panel-drop-links',
};

export function getStorageTabForHash(hash: string): StorageTabId | undefined {
  return tabs.find(tab => '#' + panelIds[tab.id] === hash)?.id;
}

export function StorageWorkflowTabs({ active, onChange }: { active: StorageTabId; onChange: (tab: StorageTabId) => void }) {
  const controls = useRef<Array<HTMLButtonElement | null>>([]);
  function handleKey(event: KeyboardEvent<HTMLButtonElement>, index: number) {
    const count = tabs.length;
    const next = event.key === 'ArrowLeft' ? (index + 1) % count
      : event.key === 'ArrowRight' ? (index - 1 + count) % count
      : event.key === 'Home' ? 0 : event.key === 'End' ? count - 1 : undefined;
    if (next === undefined) return;
    event.preventDefault();
    onChange(tabs[next].id);
    controls.current[next]?.focus();
  }

  return <div role="tablist" aria-label="تبويبات التخزين" dir="rtl"
    className="grid min-w-0 grid-cols-2 gap-1 rounded-xl border border-slate-200 bg-slate-100 p-1.5 lg:grid-cols-4">
    {tabs.map(({ id, label, icon: Icon }, index) => {
      const selected = id === active;
      return <button type="button" key={id} id={'storage-tab-' + id} role="tab" aria-selected={selected}
        aria-controls={panelIds[id]} tabIndex={selected ? 0 : -1} onClick={() => onChange(id)}
        onKeyDown={event => handleKey(event, index)} ref={button => { controls.current[index] = button; }}
        className={'inline-flex min-h-11 min-w-0 items-center gap-2 rounded-lg px-2.5 py-2 text-start text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 ' +
          (selected ? 'bg-blue-50 text-blue-900 ring-1 ring-inset ring-blue-400' : 'text-slate-700 hover:bg-white hover:text-slate-900')}>
        <Icon className="size-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 [overflow-wrap:anywhere]">{label}</span>
      </button>;
    })}
  </div>;
}

export function StorageWorkflowPanel({ tab, active, children }: { tab: StorageTabId; active: StorageTabId; children: ReactNode }) {
  return <div role="tabpanel" id={panelIds[tab]} aria-labelledby={'storage-tab-' + tab} hidden={active !== tab} tabIndex={0}
    className="min-w-0 space-y-4 rounded-lg focus-visible:outline-2 focus-visible:outline-blue-600">
    {children}
  </div>;
}
