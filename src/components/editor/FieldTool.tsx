import type { LucideIcon } from 'lucide-react';
import { useState } from 'react';
import { createPortal } from 'react-dom';

type Props = {
  icon: LucideIcon;
  label: string;
  onClick: () => void;
  disabled?: boolean;
  active?: boolean;
  tooltip?: string;
  count?: number;
  dialog?: boolean;
};

/** Keep labels readable even inside a scrolling form or a narrow toolbar. */
export function FieldTool({ icon: Icon, label, tooltip = label, onClick, disabled, active, count, dialog = true }: Props) {
  const [anchor, setAnchor] = useState<DOMRect>();
  const hide = () => setAnchor(undefined);
  return <button type="button" disabled={disabled} aria-label={label} aria-haspopup={dialog ? 'dialog' : undefined}
    aria-pressed={active} onClick={() => { hide(); onClick(); }}
    onMouseEnter={event => setAnchor(event.currentTarget.getBoundingClientRect())}
    onFocus={event => { if (event.currentTarget.matches(':focus-visible')) setAnchor(event.currentTarget.getBoundingClientRect()); }}
    onMouseLeave={hide} onBlur={hide} onKeyDown={event => {
      if (event.key === 'Escape' && anchor) { event.stopPropagation(); hide(); }
    }}
    className="relative inline-flex size-11 shrink-0 items-center justify-center rounded-lg text-blue-800 hover:bg-blue-50 focus-visible:ring-2 focus-visible:ring-blue-600 aria-pressed:bg-blue-100 disabled:opacity-50">
    <Icon size={19} aria-hidden />
    {!!count && <span aria-hidden className="absolute end-0 top-0 rounded-full bg-amber-100 px-1 text-2xs font-bold text-amber-900">{count}</span>}
    {anchor && createPortal(<span dir="rtl" role="tooltip" className="pointer-events-none fixed z-[9999] w-max max-w-[min(16rem,90vw)] -translate-x-1/2 rounded-md bg-slate-900 px-2 py-1 text-xs font-semibold text-white shadow-md"
      style={{ left: innerWidth < 280 ? '50%' : Math.max(136, Math.min(innerWidth - 136, anchor.left + anchor.width / 2)),
        ...(anchor.top > 80 ? { bottom: innerHeight - anchor.top + 4 } : { top: anchor.bottom + 4 }) }}>{tooltip}</span>, document.body)}
  </button>;
}
