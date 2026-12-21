import { useEffect, useRef, useState, type ReactNode } from 'react';
import { BookOpen, Sparkles, X } from 'lucide-react';
import { Modal } from '../common/Modal';

type Props = {
  title: string;
  sidePanel?: boolean;
  onClose: () => void;
  sources?: ReactNode;
  children: ReactNode;
};

export function NewsCopilotFrame({ title, sidePanel, onClose, sources, children }: Props) {
  const [wide, setWide] = useState(() => !!sidePanel && window.matchMedia('(min-width: 1024px)').matches);
  const [showSources, setShowSources] = useState(false);
  const panel = useRef<HTMLDivElement>(null);
  const comparing = !!sources && showSources;
  useEffect(() => {
    if (!sidePanel) return;
    const query = window.matchMedia('(min-width: 1024px)');
    const update = () => setWide(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, [sidePanel]);
  useEffect(() => {
    const node = panel.current;
    if (!wide || !node) return;
    const opener = document.activeElement;
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: 'nearest' });
    return () => {
      if (opener instanceof HTMLElement && opener.isConnected && node.contains(document.activeElement)) {
        opener.focus({ preventScroll: true });
      }
    };
  }, [wide]);
  useEffect(() => {
    if (!wide) return;
    // The side panel and editor share a workspace. Escape from its fields
    // should close the assistant first without dismissing the story.
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing || event.repeat) return;
      const target = event.target;
      if (!(target instanceof HTMLElement) || target.closest('[aria-expanded="true"][role="combobox"], [role="dialog"], [role="alertdialog"]')) return;
      if (target !== document.body && !panel.current?.closest('.form-page')?.contains(target)) return;
      if (document.querySelector('[aria-modal="true"]')) return;
      event.preventDefault();
      onClose();
    };
    document.addEventListener('keydown', escape);
    return () => document.removeEventListener('keydown', escape);
  }, [wide, onClose]);
  const tabs = sources && <div role="group" aria-label="أدوات المراجعة" className="grid grid-cols-2 gap-1 rounded-lg bg-slate-100 p-1 text-sm">
    {[{ label: 'مراجعة النص', icon: Sparkles }, { label: 'مقارنة المصادر', icon: BookOpen }].map(({ label, icon: Icon }, index) =>
      <button key={label} type="button" aria-pressed={comparing === !!index} onClick={() => setShowSources(!!index)}
        className="inline-flex min-h-11 items-center justify-center gap-1 rounded-md px-1 font-semibold text-slate-700 hover:bg-white aria-pressed:bg-white aria-pressed:text-blue-800 aria-pressed:shadow-sm">
        <Icon aria-hidden="true" className="size-4 shrink-0" />{label}
      </button>)}
  </div>;
  const content = <>
    <div hidden={comparing}>{children}</div>
    {sources && <div hidden={!comparing}>{sources}</div>}
  </>;
  if (!wide) return <Modal isOpen mobileSheet onClose={onClose} title={title} maxWidth="2xl">
    <div className="space-y-4">{tabs}{content}</div>
  </Modal>;
  return <div role="dialog" ref={panel} tabIndex={-1} aria-label={title} dir="rtl"
    onKeyDown={event => { if (event.key === 'Escape' && !event.defaultPrevented) { event.stopPropagation(); onClose(); } }}
    className="sticky top-[var(--news-assistant-top,9rem)] flex max-h-[calc(var(--news-assistant-height,100dvh)-var(--news-assistant-top,9rem)-1rem)] min-w-0 flex-col self-start overflow-hidden rounded-xl border border-slate-200 bg-white text-slate-800 shadow-sm focus:outline-none">
    <header className="flex min-h-14 shrink-0 items-center gap-2 border-b border-slate-200 bg-slate-50 px-3">
      <Sparkles className="size-4 shrink-0 text-blue-700" aria-hidden="true" />
      <h2 className="grow text-sm font-bold">{title}</h2>
      <button type="button" aria-label="إغلاق" title="إغلاق المساعد" onClick={onClose}
        className="grid size-11 shrink-0 place-items-center rounded-lg text-slate-700 hover:bg-slate-100"><X size={18} aria-hidden="true" /></button>
    </header>
    {tabs && <div className="shrink-0 px-3 pt-3">{tabs}</div>}
    <div data-assistant-scroll className="min-h-0 min-w-0 overflow-y-auto overscroll-contain p-3 [overflow-wrap:anywhere] [&_input]:max-w-full [&_select]:max-w-full">
      {content}
    </div>
  </div>;
}
