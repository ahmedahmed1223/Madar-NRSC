import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { ArrowDown, ArrowUp, X } from 'lucide-react';
import { useModalFocus } from '../../hooks/useModalFocus';

const iconButton = 'inline-flex min-h-11 min-w-11 items-center justify-center rounded-lg border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-40';

export interface PreferenceSection<K extends string> {
  key: K;
  title: string;
  mandatory?: boolean;
  mandatoryReason?: string;
}

export function SectionPreferencesDrawerFrame({ id, title, description, open, onClose, children, footer }: {
  id: string; title: string; description: string; open: boolean; onClose: () => void; children: ReactNode; footer: ReactNode;
}) {
  const dialog = useRef<HTMLDivElement>(null);
  useModalFocus(open, dialog, { close: onClose });
  if (!open) return null;
  return <div className="fixed inset-0 z-50 bg-slate-900/45" dir="rtl">
    <div id={id} ref={dialog} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby={id + '-title'}
      className="absolute inset-y-0 end-0 flex w-full flex-col border-s border-slate-200 bg-white text-slate-900 sm:max-w-md">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-slate-200 px-4 py-3 sm:px-5">
        <div className="min-w-0">
          <h2 id={id + '-title'} className="text-base font-bold">{title}</h2>
          <p className="mt-1 text-sm text-slate-600">{description}</p>
        </div>
        <button type="button" aria-label={'إغلاق ' + title} className={iconButton} onClick={onClose}>
          <X size={18} aria-hidden="true" />
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 sm:px-5">{children}</div>
      <footer className="shrink-0 space-y-2 border-t border-slate-200 px-4 py-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">{footer}</footer>
    </div>
  </div>;
}

export function SectionPreferencesList<K extends string>({ prefix, sections, hidden, onVisibility, onMove, busy = false, showSingleMove = false }: {
  prefix: string; sections: readonly PreferenceSection<K>[]; hidden: readonly K[];
  onVisibility: (key: K, visible: boolean) => void; onMove: (key: K, direction: -1 | 1) => void; busy?: boolean; showSingleMove?: boolean;
}) {
  const list = useRef<HTMLUListElement>(null);
  const before = useRef<Map<Element, number> | undefined>(undefined);
  const order = JSON.stringify(sections.map(section => section.key));
  const move = (key: K, direction: -1 | 1) => {
    if (list.current && !list.current.closest('[data-layout="broadcast"]')) {
      before.current = new Map([...list.current.children].map(row => [row, row.getBoundingClientRect().top]));
    }
    onMove(key, direction);
  };
  useLayoutEffect(() => {
    const positions = before.current;
    before.current = undefined;
    if (!positions || document.documentElement.classList.contains('reduce-motion') ||
        window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const animations: Animation[] = [];
    for (const [row, y] of positions) {
      const offset = y - row.getBoundingClientRect().top;
      // Keep controls at their final hit targets. Move only the labels of the exchanged pair.
      if (!offset || !row.isConnected) continue;
      const label = row.firstElementChild;
      if (!label?.animate) continue;
      const delta = Math.max(-14, Math.min(14, offset));
      animations.push(label.animate([{transform: 'translateY(' + delta + 'px)'}, {transform: 'none'}],
        {duration: document.documentElement.dataset.motion === 'lively' ? 220 : 180, easing: 'ease-out'}));
    }
    return () => { for (const animation of animations) animation.cancel(); };
  }, [order]);
  return <ul ref={list} className="divide-y divide-slate-100">
    {sections.map((section, index) => {
      const warningId = `${prefix}-warning-${section.key}`;
      return <li key={section.key} className="flex min-w-0 items-center justify-between gap-2 py-2">
        <div className="min-w-0">
          <label className="inline-flex min-h-11 items-center gap-2 text-sm">
            <input type="checkbox" aria-label={`عرض ${section.title}`} checked={section.mandatory || !hidden.includes(section.key)}
              disabled={section.mandatory || busy} aria-describedby={section.mandatory ? warningId : undefined}
              onChange={event => onVisibility(section.key, event.target.checked)} />{section.title}
          </label>
          {section.mandatory && <p id={warningId} className="text-xs text-amber-800">{section.mandatoryReason || 'يتضمن تنبيهات تشغيلية ولا يمكن إخفاؤه الآن'}</p>}
        </div>
        {(sections.length > 1 || showSingleMove) && <div className="flex shrink-0 gap-1">
          <button type="button" aria-label={`تقديم ${section.title}`} title={`تقديم ${section.title}`} disabled={busy || index === 0}
            onClick={() => move(section.key, -1)} className={iconButton}><ArrowUp size={16} aria-hidden="true" /></button>
          <button type="button" aria-label={`تأخير ${section.title}`} title={`تأخير ${section.title}`} disabled={busy || index === sections.length - 1}
            onClick={() => move(section.key, 1)} className={iconButton}><ArrowDown size={16} aria-hidden="true" /></button>
        </div>}
      </li>;
    })}
  </ul>;
}
