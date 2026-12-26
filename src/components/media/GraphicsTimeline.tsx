import { useEffect, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react';
import { Image, Pause, Play, Repeat, SkipBack, StepBack, StepForward, Square, Type } from 'lucide-react';
import type { OgrafTemplateDocument, OgrafTemplateLayer } from '../../shared/ografTemplateDocument';
import './GraphicsTimeline.css';

type Props = {
  fps?: 24 | 25 | 30 | 50 | 60;
  onFps?: (fps: NonNullable<Props['fps']>) => void;
  onStep?: () => void;
  doc: OgrafTemplateDocument;
  selectedId?: string;
  onSelect: (id: string) => void;
  time: number;
  onPlaying?: (playing: boolean) => void;
  onTime: (ms: number) => void;
  onChange: (doc: OgrafTemplateDocument) => void;
  busy: boolean;
};

type Interval = Pick<OgrafTemplateLayer, 'startMs' | 'endMs'>;
type Edit = 'startMs' | 'endMs' | 'move';
const limit = 86_400_000;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, Math.round(n)));
const clock = (ms: number) => new Date(ms).toISOString().slice(ms < 3_600_000 ? 14 : 11, 23);
const stamp = (ms: number) => ms === limit ? '24:00:00.000' : clock(ms);
const valid = ({ startMs, endMs }: Interval) =>
  Number.isSafeInteger(startMs) && Number.isSafeInteger(endMs) && startMs >= 0 && startMs < endMs && endMs <= limit;

function edited({ startMs, endMs }: Interval, edit: Edit, delta: number): Interval {
  if (edit === 'startMs') return { startMs: clamp(startMs + delta, 0, endMs - 1), endMs };
  if (edit === 'endMs') return { startMs, endMs: clamp(endMs + delta, startMs + 1, limit) };
  const shift = clamp(delta, -startMs, limit - endMs);
  return { startMs: startMs + shift, endMs: endMs + shift };
}

// Step on the absolute frame grid to avoid accumulating rounded milliseconds at 24/30/60 fps.
export function adjacentGraphicFrame(ms: number, fps: number, direction: 1 | -1) {
  const frame = direction === 1 ? Math.ceil((ms + 0.5) * fps / 1000) : Math.floor((ms - 0.5) * fps / 1000);
  return Math.max(0, Math.round(frame * 1000 / fps));
}

export function GraphicsTimeline({ doc, selectedId, onSelect, time, onTime, onChange, busy, onPlaying, fps = 25, onFps, onStep }: Props) {
  const [playing, setPlaying] = useState(false);
  useEffect(() => { onPlaying?.(playing && !busy); }, [busy, playing, onPlaying]);
  const [loop, setLoop] = useState(false);
  const [preview, setPreview] = useState<(Interval & { id: string }) | null>(null);
  const drag = useRef<{ layer: OgrafTemplateLayer; edit: Edit; pointer: number; x: number; scale: number; originalTime: number } | null>(null);
  const tracks = useRef<HTMLDivElement>(null);
  const duration = Math.max(0, ...doc.layers.filter(valid).map(l => l.endMs));
  const last = Math.max(0, duration - 1); // OGraf end times are exclusive.
  const cursor = Number.isFinite(time) ? clamp(time, 0, last) : 0;
  const percent = (ms: number) => Math.min(100, 100 * ms / Math.max(duration, 1)) + '%';
  const playback = useRef({ cursor, loop, onTime });
  useEffect(() => { playback.current = { cursor, loop, onTime }; }, [cursor, loop, onTime]);
  useEffect(() => {
    if (busy || !duration) {
      setPlaying(false);
      drag.current = null;
      setPreview(null);
    }
  }, [busy, duration]);
  useEffect(() => {
    const list = tracks.current;
    const row = list?.querySelector<HTMLElement>('[data-selected="true"]');
    if (!list || !row) return;
    const bounds = row.getBoundingClientRect();
    const visible = list.getBoundingClientRect();
    const top = visible.top + (list.firstElementChild?.getBoundingClientRect().height ?? 0);
    if (bounds.top < top) list.scrollTop -= top - bounds.top;
    else if (bounds.bottom > visible.bottom) list.scrollTop += bounds.bottom - visible.bottom;
  }, [selectedId]);
  useEffect(() => {
    if (!playing || busy || !duration) return;
    const origin = performance.now() - (playback.current.cursor === last ? 0 : playback.current.cursor);
    let frame: number;
    let previous = -Infinity;
    const tick = (now: number) => {
      const elapsed = Math.max(0, Math.floor(now - origin));
      if (elapsed >= duration && !playback.current.loop) {
        playback.current.onTime(last);
        setPlaying(false);
        return;
      }
      if (now - previous >= 1000 / fps - 1) {
        playback.current.onTime(elapsed % duration);
        previous = Number.isFinite(previous) ? previous + Math.max(1, Math.floor((now - previous) * fps / 1000)) * 1000 / fps : now;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, busy, duration, last, fps]);

  function seek(ms: number) {
    setPlaying(false);
    onTime(clamp(ms, 0, last));
  }

  function commit(layer: OgrafTemplateLayer, edit: Edit, next: Interval) {
    if (busy || (layer.startMs === next.startMs && layer.endMs === next.endMs)) return;
    setPlaying(false);
    onChange({ ...doc, layers: doc.layers.map(item => item.id === layer.id ? { ...item, ...next } : item) });
    onTime(edit === 'endMs' ? next.endMs - 1 : next.startMs);
  }

  function adjust(event: KeyboardEvent, layer: OgrafTemplateLayer, edit: Edit) {
    if (busy || drag.current || layer.locked) return;
    const step = event.shiftKey ? 1000 : event.altKey ? 1 : 100;
    const deltas: Record<string, number> = {
      ArrowLeft: -step, ArrowDown: -step, ArrowRight: step, ArrowUp: step,
      PageDown: -1000, PageUp: 1000, Home: -limit, End: limit,
    };
    if (!Object.hasOwn(deltas, event.key)) return;
    event.preventDefault();
    event.stopPropagation();
    onSelect(layer.id);
    commit(layer, edit, edited(layer, edit, deltas[event.key]));
  }

  function begin(event: PointerEvent<HTMLElement>, layer: OgrafTemplateLayer, edit: Edit) {
    if (busy || drag.current || layer.locked || !event.isPrimary || event.button !== 0) return;
    const axis = event.currentTarget.parentElement!.getBoundingClientRect();
    if (!axis.width) return;
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { layer, edit, pointer: event.pointerId, x: event.clientX, scale: duration / axis.width, originalTime: cursor };
    setPlaying(false);
    onSelect(layer.id);
    if (edit === 'move') onTime(clamp((event.clientX - axis.left) * duration / axis.width, layer.startMs, layer.endMs - 1));
  }

  // A gesture changes the draft once, on release. Cancellation never edits it.
  function move(event: PointerEvent<HTMLElement>, finish = false) {
    const current = drag.current;
    if (!current || current.pointer !== event.pointerId) return;
    const { layer, edit, scale, x } = current;
    const distance = event.clientX - x;
    const next = edited(layer, edit, Math.abs(distance) < 2 ? 0 : distance * scale);
    if (finish) {
      drag.current = null;
      setPreview(null);
      commit(layer, edit, next);
    } else {
      setPreview({ ...next, id: layer.id });
      onTime(edit === 'endMs' ? next.endMs - 1 : next.startMs);
    }
  }
  function cancel() {
    if (!drag.current) return;
    onTime(drag.current.originalTime);
    drag.current = null;
    setPreview(null);
  }

  return <section className="graphics-time" dir="rtl" aria-label="الخط الزمني"
    onKeyDown={event => { if (event.key === 'Escape' && drag.current) { event.stopPropagation(); cancel(); } }}>
    <div className="graphics-time-controls">
      <button type="button" aria-label={playing ? 'إيقاف المعاينة مؤقتًا' : 'تشغيل المعاينة'}
        disabled={busy || !duration} onClick={() => setPlaying(!playing)}>
        {playing ? <Pause size={17} /> : <Play size={17} />}
      </button>
      <button type="button" aria-label="العودة إلى البداية" disabled={busy || !duration} onClick={() => seek(0)}><SkipBack size={16} /></button>
      <button type="button" aria-label="تكرار المعاينة" aria-pressed={loop} disabled={busy || !duration}
        onClick={() => setLoop(!loop)}><Repeat size={16} /></button>
      {onStep && <>
        <button type="button" aria-label="الإطار السابق" disabled={busy || !cursor}
          onClick={() => { seek(adjacentGraphicFrame(cursor, fps, -1)); onStep(); }}><StepBack size={15}/></button>
        <button type="button" aria-label="الإطار التالي" disabled={busy || cursor >= last}
          onClick={() => { seek(adjacentGraphicFrame(cursor, fps, 1)); onStep(); }}><StepForward size={15}/></button>
        <select aria-label="معدل إطارات المعاينة" title="إطار في الثانية للبروفة" value={fps} disabled={busy || playing}
          onChange={event => onFps?.(Number(event.target.value) as NonNullable<Props['fps']>)}>
          {[24, 25, 30, 50, 60].map(n => <option value={n} key={n}>{n} fps</option>)}
        </select>
      </>}
      <input type="range" dir="ltr" min={0} max={last} value={cursor} disabled={busy || !duration}
        aria-label="موضع التشغيل" aria-valuetext={stamp(cursor)} onChange={event => seek(event.currentTarget.valueAsNumber)} />
      <span className="graphics-time-clock" dir="ltr"><strong>{stamp(cursor)}</strong> / {stamp(duration)}</span>
    </div>
    <div className="graphics-time-scroll" ref={tracks}>
      <div className="graphics-time-row graphics-time-scale">
        <span>الطبقات <b>{doc.layers.length}</b></span>
        <div className="graphics-time-axis" dir="ltr">
          {[0, 1, 2, 3, 4].map(n => <span key={n} aria-hidden="true">
            {duration >= 60_000 ? stamp(duration * n / 4).split('.')[0] : +(duration * n / 4000).toFixed(3) + 's'}
          </span>)}
          <input type="range" min={0} max={last} value={cursor} disabled={busy || !duration}
            aria-label="المعاينة عند" aria-valuetext={stamp(cursor)} onChange={e => seek(e.currentTarget.valueAsNumber)} />
          <i style={{ left: percent(cursor) }} />
        </div>
      </div>
      <ol aria-label="الطبقات من الأمام إلى الخلف">
        {[...doc.layers].reverse().map(layer => {
          const active = selectedId === layer.id;
          const name = layer.kind === 'text' ? (layer.value || 'نص') + (layer.field ? ' · حقل' : '')
            : layer.kind === 'shape' ? 'مستطيل' : 'صورة';
          const Icon = layer.kind === 'text' ? Type : layer.kind === 'shape' ? Square : Image;
          const range = preview?.id === layer.id ? preview : layer;
          const { startMs, endMs } = range;
          const title = valid(range) ? name + ' · ' + stamp(startMs) + ' – ' + stamp(endMs) : name;
          return <li key={layer.id} className="graphics-time-row" data-selected={active}>
            <button type="button" className="graphics-time-layer" disabled={busy} aria-pressed={active}
              title={title} onClick={() => { onSelect(layer.id); seek(valid(layer) ? layer.startMs : 0); }}>
              <Icon size={14} aria-hidden="true" /><bdi>{name}</bdi>
            </button>
            <div dir="ltr" className="graphics-time-lane" onPointerMove={e => move(e)}
              onPointerUp={e => move(e, true)} onLostPointerCapture={cancel} onPointerCancel={cancel}>
              {valid(range) ? <>
                <div className="graphics-time-clip" data-kind={layer.kind} role="button" tabIndex={busy ? -1 : 0}
                  aria-disabled={busy || !!layer.locked} aria-label={'تحريك طبقة ' + name} title={title}
                  style={{ left: percent(startMs), right: 'calc(100% - ' + percent(endMs) + ')' }}
                  onPointerDown={e => begin(e, layer, 'move')} onKeyDown={e => {
                    if (!busy && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onSelect(layer.id); seek(layer.startMs); }
                    else adjust(e, layer, 'move');
                  }}>
                  <span>{stamp(endMs - startMs)}</span>
                  {layer.entranceMs && <b aria-hidden="true" className="absolute inset-y-0 left-0 bg-white/25"
                    style={{ width: Math.min(100, 100 * layer.entranceMs / (endMs - startMs)) + '%' }} />}
                  {layer.exitMs && <b aria-hidden="true" className="absolute inset-y-0 right-0 bg-amber-400/40"
                    style={{ width: Math.min(100, 100 * layer.exitMs / (endMs - startMs)) + '%' }} />}
                  {layer.frames?.map(frame => <b key={frame.at} aria-hidden="true" className="absolute size-2 rotate-45 bg-amber-400"
                    style={{ left: 'calc(' + frame.at + '% - 4px)' }} />)}
                </div>
                {active && !layer.locked && (['startMs', 'endMs'] as const).map(edge => {
                  const start = edge === 'startMs';
                  const label = (start ? 'بداية طبقة ' : 'نهاية طبقة ') + name;
                  const first = 'clamp(0px, ' + percent(startMs) + ' - 12px, 100% - 48px)';
                  return <div key={edge} className="graphics-time-handle" role="slider" tabIndex={busy ? -1 : 0}
                    aria-disabled={busy} aria-label={label} aria-valuemin={start ? 0 : startMs + 1}
                    aria-valuemax={start ? endMs - 1 : limit} aria-valuenow={range[edge]} aria-valuetext={stamp(range[edge])}
                    title={label + ' · ' + stamp(range[edge])}
                    style={{ left: start ? first : 'clamp(' + first + ' + 24px, ' + percent(endMs) + ' - 12px, 100% - 24px)' }}
                    onPointerDown={e => begin(e, layer, edge)} onKeyDown={e => adjust(e, layer, edge)} />;
                })}
              </> : <span className="graphics-time-warning" dir="rtl">راجع توقيت الطبقة</span>}
              <i style={{ left: percent(cursor) }} />
            </div>
          </li>;
        })}
      </ol>
      {!doc.layers.length && <p className="p-3 text-center">أضف طبقة لبدء المعاينة.</p>}
    </div>
    {preview && <div className="graphics-time-hint" dir="ltr">{stamp(preview.startMs)} – {stamp(preview.endMs)}</div>}
  </section>;
}
