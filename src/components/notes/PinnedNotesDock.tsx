import { NoteText } from './NoteText';
import { useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { createPortal } from 'react-dom';
import { ArrowUpLeft, ListChecks, Pin, PinOff, Plus, StickyNote, X } from 'lucide-react';
import { useLiveData } from '../../hooks/useLiveData';
import { authClient } from '../../services/authClient';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { notify } from '../../services/notify';
import { navigateTo } from '../../services/uiEvents';
import { useNotesDrag } from './useNotesDrag';
import { useUiStyle } from '../../hooks/useUiStyle';
import type { PersonalNotesModel } from './personalNotesModel';

type DockModel = Pick<PersonalNotesModel, 'notes' | 'save' | 'pending'> & {
  open(id?: string): void;
};

type DockSlots = { toolbarSlot?: HTMLElement | null };

export function PinnedNotesDock({ model, ...slots }: DockSlots & { model?: DockModel } = {}) {
  return model ? <NotesDock model={model} /> : <ConnectedNotesDock {...slots} />;
}

function ConnectedNotesDock(slots: DockSlots) {
  useLiveData(['personalNotes']);
  return <NotesDock {...slots} model={{
    notes: apiService.getPersonalNotes(),
    pending: id => dataStore.hasPendingWrite('personalNotes', id),
    save: note => {
      apiService.savePersonalNote(note);
      return dataStore.awaitWrite('personalNotes', note.id);
    },
    open: id => navigateTo.emit(id ? `/personal-notes/${encodeURIComponent(id)}` : '/personal-notes'),
  }} />;
}

const iconButton = 'grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900 disabled:opacity-50';
const primary = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-2.5 text-xs font-bold text-white hover:bg-blue-700';

const corners = {
  bottomEnd: 'bottom-[max(4.5rem,calc(4rem+env(safe-area-inset-bottom)))] lg:bottom-4 end-3 flex-col-reverse items-end',
  bottomStart: 'bottom-[max(4.5rem,calc(4rem+env(safe-area-inset-bottom)))] lg:bottom-4 start-3 flex-col-reverse items-start',
  topEnd: 'top-[max(6.5rem,env(safe-area-inset-top))] end-3 flex-col items-end',
  topStart: 'top-[max(6.5rem,env(safe-area-inset-top))] start-3 flex-col items-start',
};
type Corner = keyof typeof corners | 'auto';
const mobileNavQuery = '(width < 48rem)';
const matchesMobileNav = () => window.matchMedia(mobileNavQuery).matches;
function watchMobileNav(callback: () => void) {
  const query = window.matchMedia(mobileNavQuery);
  query.addEventListener('change', callback);
  return () => query.removeEventListener('change', callback);
}

function NotesDock({ model, toolbarSlot }: DockSlots & { model: DockModel }) {
  const panelId = useId();
  const positionKey = 'madar.notes.corner.' + (authClient.getSession()?.user.id || 'local');
  const [corner, setCorner] = useState<Corner>(() => {
    try {
      const saved = localStorage.getItem(positionKey);
      if (saved && (saved === 'auto' || Object.hasOwn(corners, saved))) return saved as Corner;
    } catch { /* Device storage may be unavailable. */ }
    return 'auto';
  });
  const trigger = useRef<HTMLButtonElement>(null);
  const [expanded, setExpanded] = useState(false);
  const { isMidone } = useUiStyle();
  const drag = useNotesDrag(positionKey + '.free', () => setExpanded(false), isMidone && !!toolbarSlot, trigger);
  const mobileNavVisible = useSyncExternalStore(watchMobileNav, matchesMobileNav);
  const defaultSlot = toolbarSlot;
  // Keep the same portal until the drag finishes so pointer capture is not lost.
  const [draggingFromHeader, setDraggingFromHeader] = useState(false);
  const activeSlot = corner === 'auto' && (!drag.position || draggingFromHeader) ? defaultSlot : null;
  const positionMenu = useRef<HTMLSelectElement>(null);
  const restorePositionFocus = useRef(false);
  useLayoutEffect(() => {
    if (restorePositionFocus.current) positionMenu.current?.focus();
    restorePositionFocus.current = false;
  }, [activeSlot]);
  const [saving, setSaving] = useState<string | null>(null);
  const pinned = model.notes.filter(note => note.pinned && !note.archived)
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt) || a.id.localeCompare(b.id));

  function dismiss() {
    setExpanded(false);
    trigger.current?.focus();
  }

  function open(id?: string) {
    setExpanded(false);
    model.open(id);
  }

  async function unpin(id: string) {
    const note = model.notes.find(item => item.id === id);
    if (!note?.pinned || saving || model.pending?.(id)) return;
    setSaving(id);
    try {
      const result = await model.save({ ...note, pinned: false });
      if (result.queued || (result.ok && result.pending)) {
        notify({ type: 'info', message: 'حُفظ التغيير على هذا الجهاز.' });
      } else if (result.ok) {
        notify({ type: 'success', message: 'أُلغي تثبيت الملاحظة.' });
      } else {
        notify({ type: result.pending ? 'warning' : 'error', message: result.message || 'لم يتأكد إلغاء التثبيت بعد.' });
      }
    } catch {
      notify({ type: 'error', message: 'تعذّر إلغاء تثبيت الملاحظة.' });
    } finally {
      setSaving(null);
    }
  }

  const dockClass = !activeSlot
    ? 'pointer-events-none fixed z-20 flex w-[min(34rem,calc(100vw-1.5rem))] gap-2 ' + corners[corner === 'auto' ? 'bottomEnd' : corner]
    : 'relative';
  const panelPosition = !activeSlot ? 'w-full'
    : 'absolute end-0 top-full z-10 mt-2 w-[min(34rem,calc(100vw-1.5rem))]';
  const cornerStyle = !activeSlot && !drag.position && drag.safeArea ? {
    maxWidth: drag.safeArea.right-drag.safeArea.left,
    ...(corner.startsWith('top') ? { top: drag.safeArea.top } : { bottom: innerHeight-drag.safeArea.bottom }),
    ...(corner.endsWith('Start') ? { right: innerWidth-drag.safeArea.right } : { left: drag.safeArea.left }),
  } : undefined;
  const dock = (
    <aside aria-label="ملصقاتي" data-mobile-auto={!activeSlot && mobileNavVisible && corner === 'auto' && !drag.position ? true : undefined}
      onKeyDown={event => { if (event.key === 'Escape' && expanded) { event.stopPropagation(); dismiss(); } }}
      className={'pinned-notes-dock ' + dockClass} style={cornerStyle}>
      <button type="button" ref={trigger} aria-expanded={expanded} aria-controls={expanded ? panelId : undefined}
        {...drag.handlers}
        onPointerDown={event => {
          if (activeSlot && event.isPrimary && event.button === 0) setDraggingFromHeader(true);
          drag.handlers.onPointerDown(event);
        }}
        onPointerUp={event => {
          drag.handlers.onPointerUp(event);
          if (event.isPrimary) setDraggingFromHeader(false);
        }}
        onLostPointerCapture={() => {
          drag.handlers.onLostPointerCapture();
          setDraggingFromHeader(false);
        }}
        style={drag.buttonStyle} title="ملاحظاتي · اسحب لتغيير الموضع"
        onClick={event => { if (event.detail === 0 || !drag.consumeClick()) setExpanded(!expanded); }}
        className={activeSlot
          ? 'workspace-icon-button relative touch-none select-none cursor-grab active:cursor-grabbing'
          : 'pointer-events-auto touch-none select-none cursor-grab active:cursor-grabbing inline-flex min-h-[44px] min-w-[44px] max-w-full items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-2 text-sm sm:px-3 font-bold text-slate-900 shadow-md hover:border-blue-500 hover:text-blue-800'}>
        <StickyNote className={activeSlot ? 'size-5 shrink-0' : 'size-4 shrink-0 text-blue-700'} aria-hidden="true" />
        <span className={activeSlot ? 'sr-only' : 'sr-only sm:not-sr-only'}>ملاحظاتي</span>
        {pinned.length > 0 && <span className={'rounded-full bg-blue-100 px-0.5 text-center text-2xs text-blue-900 tabular-nums sm:min-w-5 sm:px-1 sm:text-xs ' + (activeSlot ? 'absolute top-0.5 end-1' : '')} aria-label={`${pinned.length} مثبتة`}>{pinned.length}</span>}
      </button>
      {expanded && <section style={drag.panelStyle} id={panelId} aria-label="الملاحظات المثبتة" className={'pointer-events-auto overflow-hidden rounded-xl bg-white text-slate-900 shadow-xl ring-1 ring-slate-300 ' + panelPosition}>
        <header className="flex items-center justify-between gap-2 border-b border-slate-200 px-3 py-1.5">
          <h2 className="flex min-w-0 items-center gap-1.5 text-sm font-bold"><Pin className="size-4 text-blue-700" aria-hidden="true" /> المثبّتة</h2>
          <div className="flex shrink-0 items-center">
            <button type="button" className={primary} onClick={() => open('new')}><Plus className="size-4" aria-hidden="true" /> ملاحظة جديدة</button>
            <button type="button" className={iconButton} aria-label="إخفاء الملصقات" onClick={dismiss}><X className="size-4" aria-hidden="true" /></button>
          </div>
        </header>
        {pinned.length ? <ul className="grid max-h-[min(45dvh,22rem)] grid-cols-1 gap-px overflow-y-auto bg-slate-200 sm:grid-cols-2">
          {pinned.map(note => {
            const total = note.checklist?.length ?? 0;
            const completed = note.checklist?.filter(item => item.checked).length ?? 0;
            return <li key={note.id} className="min-w-0 bg-slate-50 px-3 pb-3 pt-1">
              <div className="flex items-center justify-between gap-1">
                <button type="button" onClick={() => open(note.id)} className="min-h-11 min-w-0 text-start text-sm font-bold text-blue-800 hover:underline">
                  <span dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{note.title}</span>
                </button>
                <button type="button" aria-label={`إلغاء تثبيت ${note.title}`} title="إلغاء التثبيت"
                  disabled={!!saving || !!model.pending?.(note.id)} className={iconButton}
                  onClick={() => void unpin(note.id)}><PinOff className="size-4" aria-hidden="true" /></button>
              </div>
              {note.body && <NoteText text={note.body} className="line-clamp-3 whitespace-pre-wrap text-xs leading-relaxed text-slate-700 [overflow-wrap:anywhere]" />}
              {total > 0 && <p className="mt-1.5 flex items-center gap-1.5 text-xs text-slate-600"><ListChecks className="size-4" aria-hidden="true" /> {completed} من {total} مكتملة</p>}
            </li>;
          })}
        </ul> : <p className="px-3 py-4 text-sm text-slate-700">ثبّت ملاحظة لتبقى أمامك أثناء التنقّل.</p>}
        <footer className="flex flex-wrap items-center justify-between border-t border-slate-200 px-3">
          <button type="button" className="inline-flex min-h-11 items-center gap-1.5 text-sm font-semibold text-blue-800 hover:underline" onClick={() => open()}>
            عرض كل الملاحظات <ArrowUpLeft className="size-4" aria-hidden="true" />
          </button>
          <label className="text-xs">موضع الزر <select ref={positionMenu} className="min-h-11 rounded px-1" value={drag.position ? 'free' : corner} onChange={event => {
            const next = event.target.value as Corner;
            const nextSlot = next === 'auto' ? defaultSlot : null;
            restorePositionFocus.current = nextSlot !== activeSlot;
            drag.reset();
            setCorner(next);
            try { localStorage.setItem(positionKey, next); } catch { /* Position still applies in this session. */ }
          }}>
            {drag.position && <option value="free">موضع مخصص بالسحب</option>}
            <option value="auto">الموضع الافتراضي</option>
            <option value="bottomEnd">أسفل اليسار</option><option value="bottomStart">أسفل اليمين</option>
            <option value="topEnd">أعلى اليسار</option><option value="topStart">أعلى اليمين</option>
          </select></label>
        </footer>
      </section>}
    </aside>
  );
  return activeSlot ? createPortal(dock, activeSlot) : dock;
}
