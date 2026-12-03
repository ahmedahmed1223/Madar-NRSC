import { useRef } from 'react';
import { Archive, ArchiveRestore, Ellipsis, Pin, PinOff } from 'lucide-react';
import type { ChatInboxAction } from '../../shared/chatInbox';

export type ChatInboxFilter = 'all' | 'unread' | 'dm' | 'group' | 'channel' | 'archived';

export function ChatInboxFilters({ value, unread, archived, onChange }: {
  value: ChatInboxFilter;
  unread: number;
  archived: number;
  onChange: (value: ChatInboxFilter) => void;
}) {
  const filters: { id: ChatInboxFilter; name: string; count?: number }[] = [
    { id: 'all', name: 'الكل' }, { id: 'unread', name: 'غير مقروءة', count: unread },
    { id: 'dm', name: 'مباشرة' }, { id: 'group', name: 'المجموعات' },
    { id: 'channel', name: 'القنوات' }, { id: 'archived', name: 'المؤرشفة', count: archived },
  ];
  return <div role="group" aria-label="تصفية المحادثات" className="grid grid-cols-3 gap-1.5 @3xl:grid-cols-6 @4xl:grid-cols-3">
    {filters.map(filter => <button key={filter.id} type="button" aria-pressed={value === filter.id}
      onClick={() => onChange(filter.id)}
      className={'min-h-11 rounded-lg border px-1.5 text-xs font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 ' + (value === filter.id ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-slate-200 text-slate-700 hover:bg-slate-50')}>
      {filter.name}{filter.count ? <span className="ms-1 tabular-nums">({filter.count})</span> : null}
    </button>)}
  </div>;
}

export function ChatInboxActions({ pinned, archived, busy, onAction }: {
  pinned: boolean;
  archived: boolean;
  busy: boolean;
  onAction: (action: ChatInboxAction) => void;
}) {
  const details = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const actions = archived
    ? [{ id: 'restore', label: 'إعادة إلى المحادثات', icon: ArchiveRestore }] as const
    : [
      pinned ? { id: 'unpin', label: 'إلغاء تثبيت المحادثة', icon: PinOff } : { id: 'pin', label: 'تثبيت المحادثة', icon: Pin },
      { id: 'archive', label: 'أرشفة المحادثة', icon: Archive },
    ] as const;

  function close() {
    if (details.current) details.current.open = false;
    trigger.current?.focus();
  }

  return <details ref={details} className="relative shrink-0" onBlur={event => {
    if (!event.currentTarget.contains(event.relatedTarget)) event.currentTarget.open = false;
  }} onKeyDown={event => {
    if (event.key === 'Escape' && details.current?.open) {
      event.stopPropagation();
      close();
    }
  }}>
    <summary ref={trigger} aria-label="تنظيم المحادثة" title="تنظيم المحادثة"
      className="grid size-11 cursor-pointer list-none place-items-center rounded-xl border border-slate-200 bg-white text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600">
      <Ellipsis size={17} aria-hidden="true" />
    </summary>
    <div className="absolute end-0 top-full z-20 mt-1 w-44 rounded-lg border border-slate-200 bg-white p-1 shadow-lg">
      {actions.map(({ id, label, icon: Icon }) => <button key={id} type="button" disabled={busy}
        onClick={() => { close(); onAction(id); }}
        className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
        <Icon size={16} aria-hidden="true" />{label}
      </button>)}
    </div>
  </details>;
}
