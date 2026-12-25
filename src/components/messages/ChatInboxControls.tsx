import { useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Modal } from '../common/Modal';
import { Archive, ArchiveRestore, Ellipsis, Eye, EyeOff, Hash, Inbox, Mail, MessageCircle, Pin, PinOff, Users, type LucideIcon } from 'lucide-react';
import type { ChatInboxAction } from '../../shared/chatInbox';

export type ChatInboxFilter = 'all' | 'unread' | 'dm' | 'group' | 'channel' | 'archived';

export function ChatInboxFilters({ value, unread, archived, onChange }: {
  value: ChatInboxFilter;
  unread: number;
  archived: number;
  onChange: (value: ChatInboxFilter) => void;
}) {
  const filters: { id: ChatInboxFilter; name: string; icon: LucideIcon; count?: number }[] = [
    { id: 'all', name: 'الكل', icon: Inbox }, { id: 'unread', name: 'غير مقروءة', icon: Mail, count: unread },
    { id: 'dm', name: 'مباشرة', icon: MessageCircle }, { id: 'group', name: 'المجموعات', icon: Users },
    { id: 'channel', name: 'القنوات', icon: Hash }, { id: 'archived', name: 'المؤرشفة', icon: Archive, count: archived },
  ];
  return <div role="group" aria-label="تصفية المحادثات" className="midone-communication-tabs @container/inbox grid grid-cols-3 gap-1 pt-0.5 @min-[40rem]/chat-pane:grid-cols-6">
    {filters.map(({ icon: Icon, ...filter }) => <button key={filter.id} type="button" aria-pressed={value === filter.id}
      onClick={() => onChange(filter.id)}
      className={'inline-flex min-h-11 pointer-fine:min-h-8 min-w-0 items-center justify-center gap-1 rounded-lg border px-1 text-xs font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-blue-600 ' + (value === filter.id ? 'border-blue-600 bg-blue-600 text-white shadow-2xs' : 'border-slate-200/90 bg-slate-50/70 text-slate-700 hover:bg-slate-100')}>
      <Icon size={14} aria-hidden="true" className={filter.count ? 'hidden shrink-0 @min-[23rem]/inbox:block' : 'hidden shrink-0 @min-[17rem]/inbox:block'} />
      <span>{filter.name}{filter.count ? <span className="ms-1 text-3xs tabular-nums">({filter.count > 99 ? '99+' : filter.count})</span> : null}</span>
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
        // WebKit can blur the summary before dispatching the button click.
        onMouseDown={event => event.preventDefault()}
        onClick={() => { close(); onAction(id); }}
        className="flex min-h-11 w-full items-center gap-2 rounded-md px-2 text-start text-xs font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50">
        <Icon size={16} aria-hidden="true" />{label}
      </button>)}
    </div>
  </details>;
}

export function ChatPresenceSettings({ sharing, busy, onChange }: {
  sharing: boolean;
  busy: boolean;
  onChange: (sharing: boolean) => void;
}) {
  const [open, setOpen] = useState(false);
  const Icon = sharing ? Eye : EyeOff;
  return <>
    <button type="button" aria-label="خصوصية حالة الاتصال" title="خصوصية حالة الاتصال" aria-haspopup="dialog"
      onClick={() => setOpen(true)}
      className="inline-grid size-11 shrink-0 place-items-center rounded-lg border border-slate-200 text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600">
      <Icon size={17} aria-hidden="true" />
    </button>
    {open && createPortal(<Modal isOpen title="خصوصية حالة الاتصال" onClose={() => setOpen(false)} maxWidth="sm">
      <div dir="rtl" className="space-y-3">
        <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-lg border border-slate-200 p-3 text-sm font-bold text-slate-900">
          <input type="checkbox" role="switch" checked={sharing} disabled={busy} onChange={event => onChange(event.target.checked)} />
          إظهار حالة الاتصال وآخر ظهور للزملاء
        </label>
        <p className="text-sm text-slate-700">تظهر حالتك حسب آخر اتصال تلقّاه مدار من نافذة عمل مفتوحة. يمكنك إخفاؤها مع استمرار المراسلة.</p>
      </div>
    </Modal>, document.body)}
  </>;
}
