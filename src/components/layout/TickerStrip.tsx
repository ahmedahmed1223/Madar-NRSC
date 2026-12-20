import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ChevronUp, ChevronLeft, ChevronRight, History, Pause, Play, SlidersHorizontal, Zap, Newspaper, Megaphone, Workflow, Target } from 'lucide-react';
import { Modal } from '../common/Modal';
import type { TickerEntry } from '../../shared/followTicker';
import './TickerStrip.css';

const icons = { breaking: Zap, notice: Megaphone, automation: Workflow, focus: Target, source: Newspaper };
const rank = { breaking: 0, automation: 1, notice: 2, focus: 3, source: 4 };
const pixelsPerSecond = 42;
const startHold = 1400;
const endHold = 1800;

export function TickerStrip({ entries, suspended, seconds, onSettings, onOpen, onFold }: {
  entries: TickerEntry[]; suspended: boolean; seconds: number;
  onFold?: () => void; onSettings: () => void; onOpen: (path: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [historyLimit, setHistoryLimit] = useState(30);
  const [reading, setReading] = useState(false);
  const [background, setBackground] = useState(document.hidden);
  const [reduced, setReduced] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  const viewport = useRef<HTMLElement>(null);
  const [overflow, setOverflow] = useState(0);
  const [anchor, setAnchor] = useState(entries[0].key);
  const [interruptions, setInterruptions] = useState<string[]>([]);
  const previous = useRef(new Set(entries.map(entry => entry.key)));
  const currentByKey = new Map(entries.map(entry => [entry.key, entry]));
  const base = currentByKey.get(anchor) ?? entries[0];
  const hold = suspended || paused || reading || background || historyOpen;
  const active = currentByKey.get(interruptions[0]) ?? base;
  const Tag = icons[active.kind];
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

  useLayoutEffect(() => {
    const node = viewport.current!;
    node.scrollLeft = 0;
    const measure = () => {
      const excess = node.clientWidth ? node.scrollWidth - node.clientWidth : 0;
      setOverflow(excess > 1 ? excess : 0);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    observer.observe(node.firstElementChild!); // Font loading can resize only the line.
    return () => observer.disconnect();
  }, [active.key, active.text]);
  useEffect(() => {
    const preference = window.matchMedia('(prefers-reduced-motion: reduce)');
    const changed = () => setReduced(preference.matches);
    preference.addEventListener('change', changed);
    return () => preference.removeEventListener('change', changed);
  }, []);

  useEffect(() => {
    const visibility = () => setBackground(document.hidden);
    document.addEventListener('visibilitychange', visibility);
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);
  useEffect(() => {
    if (hold) return;
    const byId = new Map(entries.map(entry => [entry.key, entry]));
    const arrived = entries.filter(row => row.kind !== 'source' && !previous.current.has(row.key) && row.key !== base.key);
    previous.current = new Set(byId.keys());
    if (anchor !== base.key) setAnchor(base.key);
    setInterruptions(current => {
      if (!arrived.length && current.every(key => byId.has(key))) return current;
      return [...new Set([...arrived.map(row => row.key), ...current.filter(key => byId.has(key))])]
        .sort((a,b) => rank[byId.get(a)!.kind] - rank[byId.get(b)!.kind]);
    });
  }, [entries, hold, anchor, base.key]);

  const move = useCallback((step: number) => {
    if (interruptions.length) {
      setInterruptions(list => list.slice(1));
      return;
    }
    const rows = entriesRef.current;
    const index = rows.findIndex(entry => entry.key === base.key);
    setAnchor(rows[(Math.max(index, 0) + step + rows.length) % rows.length].key);
  }, [interruptions, base.key]);
  useEffect(() => {
    if (hold) return;
    const node = viewport.current!;
    if (!overflow || reduced) {
      if (entries.length < 2) return;
      const timer = window.setTimeout(() => move(1), seconds * 1000);
      return () => window.clearTimeout(timer);
    }
    // Use the same native scroll position for playback, swiping and the keyboard.
    // RTL starts at the right edge and advances towards negative scrollLeft.
    const sign = getComputedStyle(node).direction === 'rtl' ? -1 : 1;
    let timer = 0;
    let frame = 0;
    const play = () => {
      const from = Math.min(overflow, Math.abs(node.scrollLeft));
      const lead = from > 0 ? 0 : startHold;
      const travel = (overflow - from) * 1000 / pixelsPerSecond;
      const dwell = Math.max(seconds * 1000, lead + travel + endHold);
      const started = performance.now();
      const advance = (time: number) => {
        const elapsed = Math.max(0, time - started - lead);
        node.scrollLeft = sign * Math.min(overflow, from + elapsed * pixelsPerSecond / 1000);
        if (elapsed < travel) frame = requestAnimationFrame(advance);
        else timer = window.setTimeout(() => {
          if (entries.length > 1) move(1);
          else { node.scrollLeft = 0; play(); }
        }, dwell - lead - travel);
      };
      timer = window.setTimeout(() => { frame = requestAnimationFrame(advance); }, lead);
    };
    play();
    return () => { clearTimeout(timer); cancelAnimationFrame(frame); };
  }, [hold, reduced, overflow, active.key, active.text, entries.length, seconds, move]);

  const control = (label: string, action: () => void, Icon: typeof Play) =>
    <button type="button" className="follow-control" aria-label={label} title={label}
      onClick={() => { setReading(false); action(); }}>
      <Icon aria-hidden size={16} />
    </button>;
  return <section className="follow-strip print:hidden" aria-label="شريط المتابعة" data-kind={active.kind}>
    <span className="follow-tag"><Tag size={15} aria-hidden /><bdi>{active.label}</bdi></span>
    {active.count > 1 && <span className="follow-index" dir="ltr">{active.position} / {active.count}</span>}
    <button type="button" className="follow-story" title={active.text}
      onPointerEnter={event => { if (event.pointerType === 'mouse') setReading(true); }}
      onPointerLeave={() => setReading(false)}
      onPointerDown={event => { if (overflow && event.pointerType === 'touch') setPaused(true); }}
      onKeyDown={event => {
        if (!overflow || event.altKey || event.ctrlKey || event.metaKey) return;
        const node = viewport.current!;
        const step = Math.max(40, node.clientWidth * .65);
        if (event.key === 'Home') node.scrollLeft = 0;
        else if (event.key === 'End') node.scrollLeft = getComputedStyle(node).direction === 'rtl' ? -overflow : overflow;
        else if (event.key === 'ArrowLeft') node.scrollLeft -= step;
        else if (event.key === 'ArrowRight') node.scrollLeft += step;
        else return;
        event.preventDefault();
        setPaused(true);
      }}
      onFocus={() => setPaused(true)} onClick={() => onOpen(active.link)}>
      <bdi ref={viewport} className="follow-window" dir="auto"><span>{active.text}</span></bdi>
    </button>
    <div className="follow-controls">
      {entries.length > 1 && control('العنوان السابق', () => move(-1), ChevronRight)}
      {(entries.length > 1 || (overflow > 0 && !reduced)) &&
        control(paused ? 'استئناف الشريط' : 'إيقاف الشريط مؤقتًا', () => setPaused(!paused), paused ? Play : Pause)}
      {entries.length > 1 && control('العنوان التالي', () => move(1), ChevronLeft)}
      {control('آخر عناوين الشريط', () => { setHistoryLimit(30); setHistoryOpen(true); }, History)}
      {control('إعدادات شريط المتابعة', onSettings, SlidersHorizontal)}
      {onFold && control('طي شريط المتابعة', onFold, ChevronUp)}
    </div>
    {historyOpen && <Modal isOpen onClose={() => setHistoryOpen(false)} title="آخر عناوين الشريط" maxWidth="xl">
      <ul className="divide-y divide-slate-200" dir="rtl">
        {[...entries].sort((a,b) => (b.publishedAt ?? 0) - (a.publishedAt ?? 0)).slice(0, historyLimit).map(entry =>
          <li key={entry.key}><button type="button" className="min-h-11 w-full py-2 text-start text-sm hover:bg-slate-50"
            onClick={() => { setHistoryOpen(false); onOpen(entry.link); }}>
            <span className="flex justify-between gap-2 text-xs text-slate-600"><bdi>{entry.label}</bdi>
              {entry.publishedAt !== undefined && <time dateTime={new Date(entry.publishedAt).toISOString()}>
                {new Date(entry.publishedAt).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })}
              </time>}
            </span>
            <bdi className="block break-words">{entry.text}</bdi>
          </button></li>)}
      </ul>
      {historyLimit < entries.length && <button type="button" className="min-h-11" onClick={() => setHistoryLimit(n => n + 30)}>عرض المزيد</button>}
    </Modal>}
  </section>;
}
