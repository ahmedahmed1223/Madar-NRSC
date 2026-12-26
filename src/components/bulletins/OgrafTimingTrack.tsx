import { useRef, useState } from 'react';
import { overlapsPrimary, type OgrafInstance, type PrimaryTiming } from '../../shared/ografInstances';
import { graphicTime } from './ografInstanceDraft';

type Window = { startMs: number; durationMs: number };
type Adjustment = 'move' | 'resize';
export type ChangeTiming = (id: string, timing: Pick<OgrafInstance, 'startMs' | 'durationMs'>) => void;
const day = 86_400_000;
const timed = (item: OgrafInstance): item is OgrafInstance & Window =>
  !item.hidden && item.startMs !== undefined && !!item.durationMs && item.durationMs > 0;

/** Report every participant, including nested overlaps. Zero and touching edges are valid. */
export function timingConflicts(items: OgrafInstance[], primary?: PrimaryTiming) {
  const conflicts = new Set<string>();
  const active = items.filter(timed);
  for (const [i, a] of active.entries()) {
    if (overlapsPrimary(a, primary)) conflicts.add(a.id);
    for (const b of active.slice(i + 1)) {
      if (a.layer === b.layer && a.startMs < b.startMs + b.durationMs && b.startMs < a.startMs + a.durationMs) {
        conflicts.add(a.id);
        conflicts.add(b.id);
      }
    }
  }
  return conflicts;
}

export function adjustTiming(window: Window, action: Adjustment, deltaMs: number, limitMs = day): Window {
  const end = Math.min(day, Math.floor(limitMs));
  const { startMs, durationMs } = window;
  return action === 'move'
    ? { startMs: Math.max(0, Math.min(end - durationMs, Math.round(startMs + deltaMs))), durationMs }
    : { startMs, durationMs: Math.max(1, Math.min(end - startMs, Math.round(durationMs + deltaMs))) };
}

type Drag = { id: string; pointer: number; x: number; msPerPixel: number; before: Window; action: Adjustment };
export function OgrafTimingTrack({ items, selected, limitMs, onSelect, onTiming, currentMs, primaryTiming }: {
  items: OgrafInstance[]; selected: OgrafInstance; limitMs?: number; currentMs: number;
  primaryTiming?: PrimaryTiming;
  onSelect: (id: string) => void; onTiming?: ChangeTiming;
}) {
  const drag = useRef<Drag | null>(null);
  const [ghost, setGhost] = useState<{ id: string; timing: Window }>();
  const visible = items.filter(timed);
  if (!visible.length) return null;
  const end = Math.max(1000, ...visible.map(item => item.startMs + item.durationMs));
  const span = Math.max(end, limitMs || Math.min(day, Math.max(10000, end * 1.3)));
  const edited = ghost ? items.map(item => item.id === ghost.id ? { ...item, ...ghost.timing } : item) : items;
  const conflicts = timingConflicts(edited, primaryTiming);
  const layers = [...new Set(visible.map(item => item.layer))].sort((a, b) => b - a);
  const dragTo = (state: Drag, x: number) => adjustTiming(state.before, state.action, (x - state.x) * state.msPerPixel, limitMs);
  return <div className="min-w-0 space-y-1" role="group" aria-label="مسارات توقيت الجرافيك">
    <div dir="ltr" className="flex justify-between text-2xs tabular-nums"><span>0</span><span>{(span / 2000).toFixed(2)}</span><span>{(span / 1000).toFixed(2)} s</span></div>
    {layers.map(layer => <div key={layer} dir="ltr" className="relative h-11 overflow-hidden rounded-lg bg-slate-100 dark:bg-slate-800">
      {visible.filter(item => item.layer === layer).map(item => {
        const timing = item.id === ghost?.id ? ghost.timing : item;
        const index = items.indexOf(item) + 1;
        const active = selected.id === item.id;
        return <button type="button" key={item.id} dir="ltr" aria-pressed={active}
          aria-label={'توقيت العنصر ' + index + ' على طبقة ' + item.layer} title={graphicTime(timing)}
          className={'absolute inset-y-0 flex min-w-1 items-center justify-between overflow-hidden rounded-md border border-white px-1 text-xs font-bold text-white ' +
            (conflicts.has(item.id) ? 'bg-rose-700' : active ? 'bg-teal-700' : 'bg-slate-600') +
            (active ? ' z-10 ring-2 ring-inset ring-teal-200' : '') + (onTiming ? ' touch-none cursor-grab active:cursor-grabbing' : '')}
          style={{ left: timing.startMs / span * 100 + '%', width: timing.durationMs / span * 100 + '%' }}
          onClick={() => onSelect(item.id)}
          onKeyDown={e => {
            if (!onTiming || !['ArrowLeft', 'ArrowRight'].includes(e.key)) return;
            e.preventDefault();
            const delta = (e.key === 'ArrowRight' ? 1 : -1) * (e.shiftKey ? 1000 : 100);
            onTiming(item.id, adjustTiming(item, e.altKey ? 'resize' : 'move', delta, limitMs));
          }}
          onPointerDown={e => {
            if (!onTiming || e.button !== 0 || !e.isPrimary) return;
            const width = e.currentTarget.parentElement!.getBoundingClientRect().width;
            if (!width) return;
            drag.current = { id: item.id, pointer: e.pointerId, x: e.clientX, msPerPixel: span / width,
              before: item, action: (e.target as HTMLElement).closest('[data-resize]') ? 'resize' : 'move' };
            e.currentTarget.setPointerCapture(e.pointerId);
          }}
          onPointerMove={e => {
            const state = drag.current;
            if (onTiming && state?.pointer === e.pointerId && state.id === item.id) {
              setGhost({ id: item.id, timing: dragTo(state, e.clientX) });
            }
          }}
          onPointerUp={e => {
            const state = drag.current;
            if (onTiming && state?.pointer === e.pointerId && state.id === item.id && state.x !== e.clientX &&
                item.startMs === state.before.startMs && item.durationMs === state.before.durationMs) {
              onTiming(item.id, dragTo(state, e.clientX));
            }
          }}
          onLostPointerCapture={() => { drag.current = null; setGhost(undefined); }}>
          <span className="truncate">{index} · L{layer}</span>
          {onTiming && <span aria-hidden data-resize className="grid h-full w-4 max-w-[35%] shrink-0 cursor-ew-resize place-items-center">⁝</span>}
        </button>;
      })}
      <div aria-hidden className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-amber-400"
        style={{ left: Math.min(100, Math.max(0, currentMs / span * 100)) + '%' }} />
    </div>)}
    {ghost ? <p className="font-bold">{graphicTime(ghost.timing)}</p> : onTiming &&
      <p>اسحب الشريط لنقل الظهور أو حافته اليمنى لتعديل مدته. الأسهم تحرّكه، ومع <bdi>Alt</bdi> تتغيّر المدّة.</p>}
  </div>;
}
