import { useLayoutEffect, useRef, useState } from 'react';
import { notify } from '../../services/notify';
import { useUiStyle } from '../../hooks/useUiStyle';
import { WorkspaceLayoutDialog, type VisibleRecord, type WorkspacePreferences } from './WorkspaceLayoutDialog';
import { moveTab, orderedTabs } from '../../services/workspaceLayoutPreferences';
import { CalendarDays, ClipboardList, Clapperboard, Files, ListVideo, Newspaper, PanelsTopLeft, Route, X, Pin, SlidersHorizontal, Maximize2, Minimize2 } from 'lucide-react';
import { workspaceRecordKey, type WorkspaceRecord } from '../../services/workspaceRecords';

const recordIcons = { news: Newspaper, task: ClipboardList, story: Route, program: Clapperboard, episode: ListVideo,
  bulletin: CalendarDays, card: PanelsTopLeft } satisfies Record<WorkspaceRecord['kind'], typeof Newspaper>;


export function WorkspaceRecordTabs({ records, preferences, active, checking, mobileOpen, onToggleMobile, onOpen, onClose, onNews, onTasks }: {
  preferences: WorkspacePreferences;
  records: VisibleRecord[];
  active?: string;
  checking: boolean;
  mobileOpen: boolean;
  onToggleMobile: () => void;
  onOpen: (ref: WorkspaceRecord) => void;
  onClose: (ref: WorkspaceRecord) => void;
  onNews?: () => void;
  onTasks?: () => void;
}) {
  const { isClassic, style } = useUiStyle();
  const [customizing, setCustomizing] = useState(false);
  const dragged = useRef<string | null>(null);
  const nav = useRef<HTMLElement>(null);
  const strip = useRef<HTMLUListElement>(null);
  const { layout, update } = preferences;
  const ordered = orderedTabs(records, layout);
  // Keep only the pressed/focused tab's DOM position during a permission check.
  // Titles, draft badges and actions must disappear as soon as verification starts.
  const [anchor, setAnchor] = useState<{
    key: string; route: string; slots: { key: string; width: number; buttonWidth: number }[];
  } | null>(null);
  const pressed = useRef<string | null>(null);
  const requested = useRef<string | null>(null);
  function remember(key: string) {
    const items = strip.current?.children;
    if (!items || items.length !== ordered.length) return;
    setAnchor({ key, route: location.href, slots: ordered.map((item, index) => ({
      key: workspaceRecordKey(item), width: items[index].getBoundingClientRect().width,
      buttonWidth: items[index].firstElementChild!.getBoundingClientRect().width,
    })) });
  }
  function cancelPress() {
    pressed.current = requested.current = null;
    setAnchor(null);
  }
  useLayoutEffect(() => {
    if (!anchor) return;
    if (anchor.route !== location.href || customizing) { cancelPress(); return; }
    if (checking) {
      // WebKit may move focus to the containing navigation on mousedown.
      if (document.activeElement === nav.current) {
        strip.current?.querySelector('button')?.focus({ preventScroll: true });
      }
      return;
    }
    const current = records.find(item => workspaceRecordKey(item) === anchor.key);
    if (!current) {
      if (document.activeElement === document.body) nav.current?.focus({ preventScroll: true });
      cancelPress();
      return;
    }
    if (requested.current === anchor.key) {
      requested.current = null;
      // The normal opener also performs its own fresh, scoped reference read.
      onOpen(current);
    }
  }, [anchor, checking, records, customizing, onOpen]);
  const slots = checking && anchor ? anchor.slots : ordered;
  // A permission refresh can remove the native drag source without firing dragend.
  // Discard its handle before the next paint, even if the same tab later returns.
  useLayoutEffect(() => {
    const source = dragged.current;
    if (!source || (!checking && records.some(ref => workspaceRecordKey(ref) === source))) return;
    dragged.current = null;
    notify({ type: 'info', message: 'توقف السحب للتحقق من الصلاحيات. أعد السحب بعد ظهور التبويبات.' });
  }, [checking, records]);
  const previousSize = useRef({ width: 0, collapsed: false });
  const expanded = layout.width === 100 && layout.collapsed;
  function toggleSize() {
    if (expanded) update(previousSize.current);
    else {
      previousSize.current = { width: layout.width, collapsed: layout.collapsed };
      update({ width: 100, collapsed: true });
    }
  }
  const selectedIndex = ordered.findIndex(ref => workspaceRecordKey(ref) === active);
  const toggleLabel = expanded ? 'استعادة عرض الصفحة' : 'توسيع مساحة العمل';
  useLayoutEffect(() => {
    // Revalidation can finish between pointerdown and pointerup. Revealing the
    // previous page here moves the intended target out from under the pointer.
    if (!active || checking || (pressed.current && pressed.current !== active)) return;
    const current = strip.current?.querySelector('[aria-current="page"]');
    if (!current || !strip.current) return;
    const box = strip.current.getBoundingClientRect();
    const item = current.getBoundingClientRect();
    if (item.right > box.right || item.left < box.left) {
      strip.current.scrollLeft += (item.right + item.left - box.right - box.left) / 2;
    }
  }, [active, checking, records.length, mobileOpen, layout.tabWidth, customizing, selectedIndex]);
  return <>
    <nav ref={nav} id="workspace-records" aria-label="تبويبات مساحة العمل" tabIndex={-1}
      className={'z-[25] sm:[@media(min-height:500px)]:sticky ' + (mobileOpen ? 'flex' : 'hidden sm:[@media(min-height:500px)]:flex') + (isClassic
        ? ' min-w-0 shrink-0 items-center gap-2 border-b border-slate-300 bg-slate-100 px-3 py-1 sm:h-14 sm:gap-3 sm:px-6'
        : ' min-w-0 shrink-0 items-center gap-2 border-b border-slate-200/90 bg-slate-50/95 px-3 py-0.5 sm:gap-3 sm:px-6')}
      onKeyDown={event => { if (event.key === 'Escape' && mobileOpen && !window.matchMedia('(min-width: 640px) and (min-height: 500px)').matches) onToggleMobile(); }}>
      <div className={isClassic ? 'flex min-w-0 shrink-0 items-center gap-1.5 text-xs font-bold text-slate-800 sm:text-sm' : 'midone-record-label flex min-w-0 shrink-0 items-center gap-1.5 text-xs font-bold text-slate-700'}>
        <Files className={isClassic ? 'size-4 text-blue-700' : 'size-3.5 text-blue-700'} aria-hidden="true" />
        <span className="sr-only xl:not-sr-only">تبويبات مساحة العمل</span>
      </div>
      {slots.length ? (
        <ul ref={strip} aria-busy={checking || undefined} className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto px-0.5 py-0.5">
          {slots.map(ref => {
            if (!('title' in ref)) {
              const focused = ref.key === anchor?.key;
              return <li key={ref.key} style={{ width: ref.width }} className={`flex shrink-0 ${isClassic ? 'rounded-lg' : 'rounded-xl'} border border-slate-200 bg-slate-50`}>
                {focused && <button type="button" tabIndex={-1} aria-label="جارٍ التحقق من التبويب" style={{ width: ref.buttonWidth }}
                  className="min-h-11 truncate px-2 text-xs text-slate-600 focus-visible:outline-2 focus-visible:outline-blue-600"
                  onBlur={cancelPress} onPointerCancel={cancelPress}
                  onPointerDown={() => { pressed.current = null; }} onClick={() => {
                    if (pressed.current === ref.key) requested.current = ref.key;
                    pressed.current = null;
                  }}>جارٍ التحقق…</button>}
              </li>;
            }
            const id = workspaceRecordKey(ref);
            const selected = active === id;
            const pinned = layout.pinned.includes(id);
            const Icon = recordIcons[ref.kind];
            return (
              <li key={id} draggable onDragStart={event => {
                cancelPress();
                dragged.current = id;
                // A marker enables native drag in Firefox without exposing ids or headlines.
                event.dataTransfer.setData('application/x-madar-tab', 'move');
                event.dataTransfer.effectAllowed = 'move';
              }} onDragEnd={() => { dragged.current = null; }}
                onDragOver={event => {
                  if (dragged.current && layout.pinned.includes(dragged.current) === pinned) event.preventDefault();
                }}
                onDrop={event => {
                  if (!dragged.current) return;
                  event.preventDefault();
                  update(moveTab(ordered, layout, dragged.current, id));
                  dragged.current = null;
                }} className={`flex min-w-0 max-w-full shrink-0 items-center border ${
                  isClassic
                    ? `rounded-lg ${selected ? 'border-blue-400 bg-blue-50 text-blue-800' : 'border-slate-300 bg-white text-slate-800'}`
                    : `rounded-xl transition-colors ${selected ? 'border-blue-500 bg-blue-50 text-blue-900 shadow-2xs' : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50'}`
                }`}>
                <button type="button" aria-label={ref.title} aria-current={selected ? 'page' : undefined}
                  onFocus={() => remember(id)} onBlur={event => {
                    if (pressed.current !== id || event.relatedTarget !== nav.current) cancelPress();
                  }}
                  onPointerDown={event => {
                    if (event.button !== 0) return;
                    event.currentTarget.focus({ preventScroll: true });
                    pressed.current = id;
                    remember(id);
                  }}
                  onPointerCancel={cancelPress}
                  onKeyDown={event => { if (event.key === ' ' || event.key === 'Enter') pressed.current = id; }}
                  onClick={() => { pressed.current = null; onOpen(ref); }}
                  title={ref.title} style={{ maxWidth: layout.tabWidth }} className="flex min-h-11 min-w-0 items-center gap-2 rounded-s-lg px-2.5 text-sm font-semibold hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600">
                  <Icon className="pointer-events-none size-4 shrink-0" aria-hidden="true" />
                  <span className="pointer-events-none truncate">{ref.title}</span>
                  {ref.draft && <span className="pointer-events-none shrink-0 text-xs text-amber-800" title="مسودة محلية">مسودة</span>}
                </button>
                {pinned ? <button type="button" title="إلغاء تثبيت" aria-label={'إلغاء تثبيت ' + ref.title}
                  onClick={() => update({ pinned: layout.pinned.filter(key => key !== id) })}
                  className="grid size-11 shrink-0 place-items-center rounded-e-lg text-blue-800 hover:bg-blue-100">
                  <Pin size={16} aria-hidden />
                </button> : <button type="button" onClick={() => onClose(ref)} aria-label={`إغلاق تبويب ${ref.title}`} title="إغلاق التبويب"
                  className="grid size-11 shrink-0 place-items-center rounded-e-lg text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-blue-600">
                  <X className="size-4" aria-hidden="true" />
                </button>}
              </li>
            );
          })}
        </ul>
      ) : (
        <div className="flex min-w-0 items-center gap-2 text-xs text-slate-700 sm:text-sm">
          <span role="status" className="sr-only lg:not-sr-only">{checking ? 'جارٍ التحقق من التبويبات المحفوظة…' : 'تظهر هنا سجلات العمل التي تفتحها.'}</span>
          {onNews && <button type="button" aria-label="فتح الأخبار" title="فتح الأخبار" onClick={onNews}
            className="inline-flex size-11 shrink-0 items-center justify-center gap-1 rounded-lg text-blue-700 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600 sm:w-auto sm:px-2">
            <Newspaper size={16} aria-hidden="true" /><span className="hidden sm:inline">الأخبار</span>
          </button>}
          {onTasks && <button type="button" aria-label="فتح المهام" title="فتح المهام" onClick={onTasks}
            className="inline-flex size-11 shrink-0 items-center justify-center gap-1 rounded-lg text-blue-700 hover:bg-blue-100 focus-visible:outline-2 focus-visible:outline-blue-600 sm:w-auto sm:px-2">
            <ClipboardList size={16} aria-hidden="true" /><span className="hidden sm:inline">المهام</span>
          </button>}
        </div>
      )}
      {style === 'midone' && !checking && ordered.length >= 4 && <select
        aria-label="الانتقال إلى تبويب مفتوح" title="الانتقال إلى تبويب مفتوح"
        value="" className="min-h-11 w-24 min-w-0 shrink-0 truncate rounded-lg border border-slate-300 bg-white px-2 text-xs font-semibold text-slate-700 sm:w-32"
        onChange={event => {
          const record = ordered.find(item => workspaceRecordKey(item) === event.target.value);
          if (record) onOpen(record);
        }}>
        <option value="">تبويبات ({ordered.length})</option>
        {ordered.map(record => <option key={workspaceRecordKey(record)} value={workspaceRecordKey(record)}>{record.title}</option>)}
      </select>}
      <div className="ms-auto flex shrink-0 items-center">
        <button type="button" aria-label={toggleLabel} title={toggleLabel}
          onClick={toggleSize}
          className="hidden size-11 place-items-center rounded-lg text-slate-700 hover:bg-slate-200 lg:grid">
          {expanded ? <Minimize2 size={17} aria-hidden /> : <Maximize2 size={17} aria-hidden />}
        </button>
        <button type="button" title="تخصيص مساحة العمل" aria-label="تخصيص مساحة العمل" aria-haspopup="dialog"
          onClick={() => setCustomizing(true)} className="grid size-11 place-items-center rounded-lg text-slate-700 hover:bg-slate-200">
          <SlidersHorizontal size={17} aria-hidden />
        </button>
      </div>
      {mobileOpen && <button type="button" onClick={onToggleMobile} aria-label="طي تبويبات مساحة العمل" title="طي التبويبات"
        className="ms-auto grid size-11 shrink-0 place-items-center rounded-lg text-slate-600 hover:bg-slate-200 focus-visible:outline-2 focus-visible:outline-blue-600 sm:[@media(min-height:500px)]:hidden">
        <X size={16} aria-hidden="true" />
      </button>}
    </nav>
    {customizing && <WorkspaceLayoutDialog preferences={preferences} records={checking ? [] : ordered} active={active}
      closeRecord={onClose} onClose={() => setCustomizing(false)} />}
  </>;
}
