import { Archive } from 'lucide-react';
import { createContext, lazy, Suspense, useContext, useId, useRef, useState, type ReactNode } from 'react';

const ArchiveTriggerContext = createContext<ReactNode>(null);

export const useEditorialArchiveTrigger = () => useContext(ArchiveTriggerContext);

const ArchiveBrowser = lazy(() => import('./MediaArchive').then(module => ({ default: module.ArchiveEditorialBrowser })));

export function EditorialArchivePanel({ available, children, label = 'أرشيف الخبر' }: { available: boolean; children: ReactNode; label?: string }) {
  const [open, setOpen] = useState(false);
  const [generation, setGeneration] = useState(0);
  const [wide, setWide] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLElement>(null);
  const id = useId();
  const expanded = available && open;
  const show = () => {
    setGeneration(value => value + 1);
    setOpen(true);
    requestAnimationFrame(() => panel.current?.focus());
  };
  const close = () => {
    setOpen(false);
    opener.current?.focus();
  };
  const trigger = available ? <button ref={opener} type="button" aria-expanded={expanded} aria-controls={id}
    className="ms-auto inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-800 focus-visible:outline-2 focus-visible:outline-blue-600 sm:gap-2 sm:px-3 sm:text-sm"
    onClick={expanded ? close : show}><Archive size={17} aria-hidden="true" />{label}</button> : null;
  return <div className="@container min-w-0">
    <div className={expanded
      ? 'grid min-w-0 grid-cols-1 items-start gap-4 ' + (wide ? '@4xl:grid-cols-[minmax(0,3fr)_minmax(0,2fr)]' : '@4xl:grid-cols-[minmax(0,7fr)_minmax(0,3fr)]')
      : 'min-w-0'}>
      <div className="min-w-0"><ArchiveTriggerContext.Provider value={trigger}>{children}</ArchiveTriggerContext.Provider></div>
      {available && <section ref={panel} id={id} hidden={!expanded} aria-labelledby={id + '-title'} tabIndex={-1}
        className="min-w-0 scroll-mt-4 space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3 mb-[var(--editor-actions-height,0px)] sm:mb-0 focus-visible:outline-2 focus-visible:outline-blue-600 @4xl:sticky @4xl:top-0 @4xl:max-h-[calc(100dvh-var(--workspace-toolbar-height)-2rem)] @4xl:overflow-y-auto"
        onKeyDown={event => {
          if (!event.defaultPrevented && event.key === 'Escape') {
            event.preventDefault();
            event.stopPropagation();
            close();
          }
        }}>
        <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
          <h2 id={id + '-title'} className="font-bold text-slate-900">{label}</h2>
          <button type="button" className="min-h-11 rounded-md px-2 text-sm font-semibold text-slate-700 focus-visible:outline-2 focus-visible:outline-blue-600"
            onClick={close}>طي الأرشيف</button>
        </div>
        <fieldset className="hidden min-w-0 gap-4 rounded-lg border border-slate-200 px-2 @4xl:flex">
          <legend className="px-1 text-xs font-semibold text-slate-700">عرض لوحة الأرشيف</legend>
          {([{ value: false, label: 'أضيق' }, { value: true, label: 'أوسع' }]).map(option =>
            <label key={option.label} className="inline-flex min-h-11 items-center gap-1.5 text-sm text-slate-800">
              <input type="radio" name={id + '-size'} checked={wide === option.value} onChange={() => setWide(option.value)} />
              {option.label}
            </label>)}
        </fieldset>
        {generation > 0 && <Suspense fallback={<p role="status">جارٍ فتح أرشيف الخبر…</p>}>
          <ArchiveBrowser expanded={expanded} generation={generation} />
        </Suspense>}
      </section>}
    </div>
  </div>;
}
