import React, { createContext, useContext, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowRight, X } from 'lucide-react';
import { DraftStatus } from './DraftStatus';
import type { FormDraftStatus } from '../../hooks/useFormDraft';
import { confirmDialog } from '../../services/dialogs';
import { canFocus, tabStops, trapTab } from '../../shared/focus';
import { writeBrowserHistory } from '../../services/browserHistory';

interface FormPageProps {
  isOpen: boolean;
  onClose: () => void | boolean | Promise<void | boolean>;
  closeLabel?: string;
  closeDisabled?: boolean;
  stickyHeader?: boolean;
  drawer?: boolean;
  title: string;
  subtitle?: string;
  children: React.ReactNode;
  /** Accepted for drop-in compatibility with Modal; pages size themselves. */
  maxWidth?: string;
  size?: string;
  draft?: FormDraftStatus;
}

export const FORM_PAGE_ROOT_ID = 'form-page-root';
const FormPageRootContext = createContext<string | undefined>(undefined);

export function FormPageScope({ rootId, children }: { rootId: string; children: React.ReactNode }) {
  return <FormPageRootContext.Provider value={rootId}>{children}</FormPageRootContext.Provider>;
}

const OPEN_CLASS = 'form-page-open';
const openForms: string[] = [];
// The app restores scroll itself after closing a form when the browser allows it.
if (typeof window !== 'undefined') {
  try {
    if ('scrollRestoration' in window.history) window.history.scrollRestoration = 'manual';
  } catch {
    // Embedded previews can restrict History API writes.
  }
}
let seq = 0;

const WIDTHS: Record<string, string> = {
  sm: 'max-w-2xl',
  md: 'max-w-2xl',
  lg: 'max-w-3xl',
  xl: 'max-w-3xl',
  '2xl': 'max-w-4xl',
  '4xl': 'max-w-5xl',
  '6xl': 'max-w-6xl',
};

/**
 * Create/edit form shown as its own page inside the app shell (the current screen is hidden
 * while it is open). Browser Back closes it, and the screen underneath keeps its scroll position.
 */
export const FormPage: React.FC<FormPageProps> = ({
  isOpen, onClose, closeLabel, closeDisabled, stickyHeader, drawer, title, subtitle, children, maxWidth, size, draft,
}) => {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const scopedRootId = useContext(FormPageRootContext);
  const rootId = scopedRootId ?? FORM_PAGE_ROOT_ID;
  const asDrawer = drawer && !scopedRootId;
  const onCloseRef = useRef<() => boolean | Promise<boolean>>(() => true);
  const confirming = useRef(false);
  const requestClose = async () => {
    if (closeDisabled || confirming.current) return false;
    confirming.current = true;
    try {
      if (draft?.dirty && draft.error && !(await confirmDialog({
        title: 'تغييرات غير محفوظة', message: 'تعذر حفظ نسخة الاستعادة. المغادرة ستفقد التغييرات.',
        confirmLabel: 'مغادرة دون حفظ', cancelLabel: 'البقاء', danger: true,
      }))) return false;
      return (await onClose()) !== false;
    } finally {
      confirming.current = false;
    }
  };
  onCloseRef.current = requestClose;
  const pageRef = useRef<HTMLElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    setRoot(document.getElementById(rootId));
  }, [rootId]);

  const openForm = () => {
    const id = `form-page-${++seq}`;
    const address = window.location.href;
    // Whichever actually scrolls: the content column or the window.
    const column = document.getElementById(rootId)?.parentElement;
    const scroller = column && column.scrollHeight > column.clientHeight ? column : null;
    const savedScroll = scroller ? scroller.scrollTop : window.scrollY;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    let closedByHistory = false;

    openForms.push(id);
    document.body.classList.add(OPEN_CLASS);
    const main = asDrawer ? document.getElementById('app-main') : null;
    const wasInert = main?.inert;
    if (main) main.inert = true;
    // Keep a quick conversation and its draft mounted behind the modal drawer.
    // The existing layer check skips inert elements, leaving nested pickers in charge.
    const chat = asDrawer ? document.querySelector<HTMLElement>('[data-intercom-drawer]:not([inert])') : null;
    if (chat) chat.inert = true;
    if (!asDrawer) {
      if (scroller) scroller.scrollTop = 0;
      else window.scrollTo(0, 0);
    }

    const pushFormEntry = () => writeBrowserHistory('push', { ...(history.state || {}), nrcsFormPage: id });
    pushFormEntry();
    const onPop = async () => {
      if (openForms.at(-1) !== id || history.state?.nrcsFormPage === id) return;
      closedByHistory = true;
      const closed = await onCloseRef.current();
      if (closed === false) {
        closedByHistory = false;
        pushFormEntry();
      }
    };
    window.addEventListener('popstate', onPop);
    const onKey = (event: KeyboardEvent) => {
      if ((event.key !== 'Tab' && event.key !== 'Escape') || event.defaultPrevented || event.isComposing || openForms.at(-1) !== id) return;
      // Ignore hidden or inert layers underneath this form, but let an open prompt or picker own its keys.
      const layers = document.querySelectorAll<HTMLElement>('[role=dialog]:not(.form-drawer), [role=alertdialog]');
      if (Array.from(layers).some(canFocus)) return;
      if (document.activeElement?.matches('[role=combobox][aria-expanded=true]')) return;
      if (asDrawer && event.key === 'Tab' && pageRef.current) {
        trapTab(event, pageRef.current);
        return;
      }
      if (event.key !== 'Escape') return;
      event.preventDefault();
      void onCloseRef.current();
    };
    window.addEventListener('keydown', onKey);

    // Put the cursor in the first field.
    const t = window.setTimeout(() => {
      const body = bodyRef.current;
      const active = document.activeElement;
      if (active && active !== trigger && active !== document.body) return;
      const controls = body ? tabStops(body) : [];
      const first =
        controls.find(control => control.matches('[data-autofocus]')) ||
        controls.find(control => control.matches('input[required], select[required], textarea[required]')) ||
        controls.find(control => control.matches('input:not([type=url]):not([type=file]), select, textarea'));
      (first || pageRef.current)?.focus({ preventScroll: true });
    }, 50);

    return () => {
      if (main) main.inert = !!wasInert;
      if (chat) chat.inert = false;
      window.clearTimeout(t);
      window.removeEventListener('popstate', onPop);
      window.removeEventListener('keydown', onKey);
      const wasTop = openForms.at(-1) === id;
      openForms.splice(openForms.indexOf(id), 1);
      const revealedForm = openForms.at(-1);
      if (!wasTop) return;
      const reveal = () => {
        window.requestAnimationFrame(() => {
          if (openForms.at(-1) !== revealedForm) return;
          if (!revealedForm) document.body.classList.remove(OPEN_CLASS);
          if (scroller) scroller.scrollTop = savedScroll;
          else window.scrollTo(0, savedScroll);
          if (canFocus(trigger) && document.activeElement === document.body) trigger.focus({ preventScroll: true });
        });
      };
      if (closedByHistory || history.state?.nrcsFormPage !== id) { reveal(); return; }

      // A pending same-document traversal can cancel an immediate reload or click in the old view.
      let timeout: number;
      const settle = () => {
        window.clearTimeout(timeout);
        window.removeEventListener('popstate', onReturn);
        reveal();
      };
      const onReturn = () => { if (history.state?.nrcsFormPage !== id) settle(); };
      const recoverHistory = () => {
        if (history.state?.nrcsFormPage === id) {
          const { nrcsFormPage: _, ...currentEntry } = history.state;
          writeBrowserHistory('replace', revealedForm ? { ...currentEntry, nrcsFormPage: revealedForm } : currentEntry);
        }
        settle();
      };
      if (window.location.href !== address) { recoverHistory(); return; }
      window.addEventListener('popstate', onReturn);
      timeout = window.setTimeout(recoverHistory, 1500);
      try {
        history.back();
      } catch {
        recoverHistory();
      }
    };
  };

  useEffect(() => {
    if (!isOpen) return;
    let cancelled = false;
    let dispose: (() => void) | undefined;
    // React Strict Mode replays setup and cleanup before the first paint. Register the
    // history entry only for the effect that survives, so the replay cannot go Back.
    queueMicrotask(() => {
      if (!cancelled) dispose = openForm();
    });
    return () => {
      cancelled = true;
      dispose?.();
    };
    // The open form owns its scroll position, trigger and history entry until it closes.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!isOpen) return null;

  const width = WIDTHS[(size || maxWidth || '2xl') as string] || 'max-w-4xl';
  const CloseIcon = closeLabel ? X : ArrowRight;
  const headerPosition = asDrawer ? ' sticky z-20 top-0 bg-slate-100 py-2' : stickyHeader
    ? ' sticky z-20 bg-slate-100 py-2 ' + (scopedRootId ? 'top-0' : 'top-[var(--workspace-toolbar-height,0px)]')
    : '';
  const page = (
    <section ref={pageRef} tabIndex={-1} className={`form-page midone-form-page w-full ${width} mx-auto space-y-4`} aria-label={title}>
      {/* A form page is a screen: its title is the strap, like every screen title (DESIGN.md). */}
      <div className={'midone-form-heading flex min-w-0 items-start gap-2 sm:gap-3' + headerPosition}>
        <button
          type="button"
          onClick={requestClose}
          disabled={closeDisabled}
          className="inline-flex items-center gap-1.5 min-h-11 px-3 rounded-lg text-xs font-bold text-slate-700 bg-white hover:bg-slate-50 border border-slate-300 transition-colors shrink-0 max-w-[46%] wrap-anywhere disabled:opacity-50"
        >
          <CloseIcon className="size-4 shrink-0" aria-hidden="true" />
          {closeLabel ?? 'رجوع'}
        </button>
        <div className="min-w-0 pt-0.5 wrap-anywhere">
          <h1 className="form-page-title text-slate-900 inline-block! max-w-full wrap-anywhere">{title}</h1>
          {subtitle && <p className="max-w-prose text-sm leading-relaxed text-slate-600 mt-1">{subtitle}</p>}
        </div>
      </div>
      <div ref={bodyRef} className="midone-form-body min-w-0 rounded-2xl border border-slate-200 bg-white p-3 sm:p-5">
        {draft && <DraftStatus draft={draft} disabled={closeDisabled} />}
        {children}
      </div>
    </section>
  );

  if (root && asDrawer) return createPortal(
    <div role="dialog" aria-modal="true" aria-label={title} className="form-drawer fixed inset-0 z-40 flex justify-end bg-slate-900/45" dir="rtl">
      <div className={`h-full w-full ${width} overflow-y-auto overscroll-contain bg-slate-100 px-3 sm:px-5 pb-[max(2rem,env(safe-area-inset-bottom))] shadow-2xl`}>
        {page}
      </div>
    </div>, root);
  if (root) return createPortal(scopedRootId
    ? <div className="fixed inset-0 z-30 overflow-y-auto bg-slate-50 p-4 sm:p-6">{page}</div>
    : page, root);
  if (typeof document === 'undefined') return page;
  // Outside the app shell: fall back to a full-screen page.
  return createPortal(
    <div className="fixed inset-0 z-50 bg-slate-50 overflow-y-auto p-4 sm:p-6">{page}</div>,
    document.body
  );
};
