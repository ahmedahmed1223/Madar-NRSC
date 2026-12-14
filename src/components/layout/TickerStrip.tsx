import { useCallback, useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Pause, Play, SlidersHorizontal, Zap, Newspaper, Megaphone, Workflow } from 'lucide-react';
import type { TickerEntry } from '../../shared/followTicker';
import './TickerStrip.css';

const icons = { breaking: Zap, notice: Megaphone, automation: Workflow, source: Newspaper };
const rank = { breaking: 0, automation: 1, notice: 2, source: 3 };

export function TickerStrip({ entries, suspended, seconds, onSettings, onOpen }: {
  entries: TickerEntry[]; suspended: boolean; seconds: number;
  onSettings: () => void; onOpen: (path: string) => void;
}) {
  const [paused, setPaused] = useState(false);
  const [reading, setReading] = useState(false);
  const [background, setBackground] = useState(document.hidden);
  const [anchor, setAnchor] = useState(entries[0].key);
  const [interruptions, setInterruptions] = useState<string[]>([]);
  const previous = useRef(new Set(entries.map(entry => entry.key)));
  const currentByKey = new Map(entries.map(entry => [entry.key, entry]));
  const base = currentByKey.get(anchor) ?? entries[0];
  const hold = suspended || paused || reading || background;
  const active = currentByKey.get(interruptions[0]) ?? base;
  const Tag = icons[active.kind];
  const entriesRef = useRef(entries);
  entriesRef.current = entries;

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
    if (hold || entries.length < 2) return;
    const timer = window.setTimeout(() => move(1), seconds * 1000);
    return () => window.clearTimeout(timer);
  }, [hold, active.key, entries.length, seconds, move]);

  const control = (label: string, action: () => void, Icon: typeof Play) =>
    <button type="button" className="follow-control" aria-label={label} title={label} onClick={action}>
      <Icon aria-hidden size={16} />
    </button>;
  return <section className="follow-strip print:hidden" aria-label="شريط المتابعة" data-kind={active.kind}
    onPointerEnter={event => { if (event.pointerType === 'mouse') setReading(true); }}
    onPointerLeave={() => setReading(false)}>
    <span className="follow-tag"><Tag size={15} aria-hidden /><bdi>{active.label}</bdi></span>
    {active.count > 1 && <span className="follow-index" dir="ltr">{active.position} / {active.count}</span>}
    <button type="button" className="follow-story" title={active.text}
      onFocus={() => setPaused(true)} onClick={() => onOpen(active.link)}>
      <bdi key={active.key}>{active.text}</bdi>
    </button>
    <div className="follow-controls">
      {entries.length > 1 && <>
        {control('العنوان السابق', () => move(-1), ChevronRight)}
        {control(paused ? 'استئناف الشريط' : 'إيقاف الشريط مؤقتًا', () => setPaused(!paused), paused ? Play : Pause)}
        {control('العنوان التالي', () => move(1), ChevronLeft)}
      </>}
      {control('إعدادات شريط المتابعة', onSettings, SlidersHorizontal)}
    </div>
  </section>;
}
