import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ChevronFirst, Clapperboard, Layers, Pause, Play, Plus, Scissors, Trash2, Undo2, Redo2 } from 'lucide-react';
import type { NewsMediaCue } from '../../shared/newsMediaTimeline';
import type { OgrafInstance } from '../../shared/ografInstances';
import { SearchableSelect } from '../common/SearchableSelect';
import { montageTimecode } from '../media/montageTime';
import { NewsTimelinePreview, type TimelineSource } from './NewsTimelinePreview';
import { clipEnd, mediaTrack, movingSource, splitCue, trackConflict } from './newsTimelineEditing';

type Props = {
  cues: NewsMediaCue[];
  onChange: (items: NewsMediaCue[]) => void;
  sources: TimelineSource[];
  graphics: OgrafInstance[];
  onGraphicsChange?: (items: OgrafInstance[]) => void;
  onEditGraphics?: () => void;
  onEditSources?: () => void;
  readOnly: boolean;
};

const kinds = { image: 'صورة', cover: 'الغلاف', video: 'فيديو', audio: 'صوت' };
const keyOf = (source: Pick<TimelineSource, 'sourceId' | 'kind'>) => source.kind + ':' + source.sourceId;
const button = 'inline-flex min-h-11 items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 text-xs font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-45';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-sm text-slate-900 tabular-nums';
const layers = Array.from({ length: 8 }, (_, i) => i);
const endLimit = 86_400_000;

function Seconds({ label, value, onChange, min = 0 }: {
  label: string; value: number; onChange: (ms: number) => void; min?: number;
}) {
  return <label className="min-w-0 space-y-1">{label}
    <input type="number" dir="ltr" step="0.001" min={min} max={86400} className={field}
      value={value / 1000} onChange={e => {
        const next = e.target.valueAsNumber;
        onChange(Number.isFinite(next) ? Math.max(0, Math.min(endLimit, Math.round(next * 1000))) : 0);
      }} />
  </label>;
}

export function NewsMediaTimeline({ cues, sources, graphics, onChange, onGraphicsChange, onEditGraphics, onEditSources, readOnly }: Props) {
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [selection, setSelection] = useState('');
  const [sourceKey, setSourceKey] = useState('');
  const [layer, setLayer] = useState(0);
  const [undo, setUndo] = useState<NewsMediaCue[][]>([]);
  const [redo, setRedo] = useState<NewsMediaCue[][]>([]);
  const [zoom, setZoom] = useState(1);
  const drag = useRef<{ id: string; x: number } | null>(null);
  const selected = cues.find(c => c.id === selection);
  const graphic = graphics.find(g => g.id === selection);
  const sourceIndex = useMemo(() => new Map(sources.map(s => [keyOf(s), s])), [sources]);
  const choices = useMemo(() => [{ label: 'اختر مادة', value: '', fixed: true }, ...sources.map(s => ({
    label: kinds[s.kind] + ' · ' + s.title, value: keyOf(s),
  }))], [sources]);
  const source = sourceIndex.get(sourceKey);
  const duration = Math.max(0, ...cues.map(clipEnd), ...graphics.map(g =>
    !g.hidden && g.startMs !== undefined ? g.startMs + (g.durationMs ?? 0) : 0));
  const span = Math.max(1000, duration);
  const tracks = useMemo(() => {
    const rows = new Map<string, { id: string; label: string; start: number; length: number; graphic?: boolean }[]>();
    for (const g of [...graphics].sort((a, b) => b.layer - a.layer)) {
      if (g.hidden || g.startMs === undefined || !g.durationMs) continue;
      const name = 'جرافيك ' + g.layer;
      const row = rows.get(name) ?? [];
      row.push({ id: g.id, label: g.values[0]?.text || 'جرافيك', start: g.startMs, length: g.durationMs, graphic: true });
      rows.set(name, row);
    }
    for (const cue of [...cues].sort((a, b) => Number(a.kind === 'audio') - Number(b.kind === 'audio') ||
      (b.layer ?? 0) - (a.layer ?? 0) || a.startMs - b.startMs)) {
      const name = mediaTrack(cue);
      const row = rows.get(name) ?? [];
      row.push({ id: cue.id, label: sourceIndex.get(keyOf(cue))?.title || 'مصدر غير متاح', start: cue.startMs, length: cue.durationMs });
      rows.set(name, row);
    }
    return Array.from(rows);
  }, [graphics, cues, sourceIndex]);
  const pause = useCallback(() => setPlaying(false), []);
  const seek = useCallback((ms: number) => {
    setPlaying(false);
    setPosition(Math.min(duration, Math.max(0, Math.round(ms))));
  }, [duration]);
  const clock = useRef(0);
  useEffect(() => {
    if (!playing) return;
    let frame: number;
    let lastFrame = 0;
    const tick = (now: number) => {
      const elapsed = Math.max(0, Math.round(now - clock.current));
      if (now - lastFrame >= 30 || elapsed >= duration) {
        setPosition(Math.min(duration, elapsed));
        lastFrame = now;
      }
      if (elapsed >= duration) pause();
      else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    document.addEventListener('visibilitychange', pause);
    return () => { cancelAnimationFrame(frame); document.removeEventListener('visibilitychange', pause); };
  }, [playing, duration, pause]);
  useEffect(() => { setPosition(p => Math.min(p, duration)); }, [duration]);

  function change(next: NewsMediaCue[]) {
    if (readOnly) return;
    pause();
    setUndo(list => [...list.slice(-19), cues]);
    setRedo([]);
    onChange(next);
  }
  function select(id: string, ms: number) { setSelection(id); seek(ms); }
  function patch(value: Partial<NewsMediaCue>) {
    change(cues.map(c => c.id === selection ? { ...c, ...value } : c));
  }
  function patchGraphic(value: Partial<OgrafInstance>) {
    pause();
    if (!readOnly) onGraphicsChange?.(graphics.map(g => g.id === selection ? { ...g, ...value } : g));
  }
  function insert() {
    if (!source || readOnly || cues.length >= 100) return;
    const audio = source.kind === 'audio';
    const start = Math.max(position, ...cues.filter(c => (c.layer ?? 0) === layer && (c.kind === 'audio') === audio).map(clipEnd));
    const id = crypto.randomUUID();
    change([...cues, { id, kind: source.kind, sourceId: source.sourceId, layer, inMs: 0, startMs: start,
      durationMs: Math.round((source.seconds && source.seconds > 0 ? source.seconds : 5) * 1000) }]);
    setSelection(id);
    setPosition(start);
  }
  const conflict = useMemo(() => trackConflict(cues), [cues]);
  const missing = cues.some(cue => !sourceIndex.has(keyOf(cue)));
  const canSplit = selected && position > selected.startMs && position < clipEnd(selected) && cues.length < 100;
  return <section aria-label="مونتاج المادة" dir="rtl" className="@container min-w-0 space-y-3 rounded-2xl border border-slate-200 bg-white p-3 text-slate-900 sm:p-4"
    style={{ scrollMarginTop: 'calc(var(--workspace-toolbar-height, 4rem) + var(--news-toolbar-height, 0px) + 1rem)' }}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="flex items-center gap-2 font-bold"><Clapperboard size={18} aria-hidden /> المونتاج الأولي</h3>
      <span className="text-xs text-slate-600">{readOnly ? 'معاينة فقط' : 'تُحفظ التوقيتات مع المادة دون تغيير الملفات الأصلية'}</span>
    </div>
    <div className="grid min-w-0 items-start gap-4 @3xl:grid-cols-[minmax(0,1.25fr)_minmax(18rem,1fr)]">
      <div className="min-w-0">
        <NewsTimelinePreview {...{ cues, sources, graphics, position, playing }} onPause={pause} onSeek={seek} />
        <div dir="ltr" className="mt-2 flex flex-wrap items-center gap-1">
          <button type="button" className={button} onClick={() => seek(0)} aria-label="العودة للبداية" title="العودة للبداية"><ChevronFirst size={16}/></button>
          <button type="button" className={button} disabled={!duration} onClick={() => {
            if (playing) return pause();
            const at = position >= duration ? 0 : position;
            clock.current = performance.now() - at;
            setPosition(at);
            setPlaying(true);
          }} aria-label={playing ? 'إيقاف المعاينة' : 'تشغيل المعاينة'}>{playing ? <Pause size={17}/> : <Play size={17}/>}</button>
          <span className="ms-auto font-mono text-xs">{montageTimecode(position)} / {montageTimecode(duration)}</span>
        </div>
      </div>
      <div className="min-w-0 space-y-3 text-xs font-semibold text-slate-700">
        {!readOnly && <>
          <div className="flex flex-wrap items-center gap-2">
            {onEditSources && <button type="button" className={button} onClick={() => { pause(); onEditSources(); }}>إدارة الوسائط</button>}
            {onEditGraphics && <button type="button" className={button} onClick={() => { pause(); onEditGraphics(); }}><Layers size={15}/> الجرافيك</button>}
          </div>
          <SearchableSelect label="مصدر المقطع" aria-label="مصدر المقطع" searchLabel="بحث في مصادر المونتاج" options={choices}
            value={source ? sourceKey : ''} onChange={setSourceKey} className={field}/>
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="طبقة الإضافة" className={field + ' flex-1'} value={layer} onChange={e => setLayer(Number(e.target.value))}>
              {layers.map(n => <option key={n} value={n}>طبقة {n + 1}</option>)}
            </select>
            <button type="button" disabled={!source || cues.length >= 100} onClick={insert}
              className="inline-flex min-h-11 items-center justify-center gap-1 rounded-lg bg-blue-600 px-3 text-white hover:bg-blue-700 disabled:opacity-50">
              <Plus size={16}/> إضافة إلى الشريط
            </button>
          </div>
          <p className="font-normal leading-relaxed">{sources.length ? 'يُضاف المقطع عند المؤشر أو بعد آخر مقطع في الطبقة. اختر طبقة أعلى للتراكب.' : 'أضف فيديو أو صورة إلى المادة للبدء.'}</p>
        </>}
        {onGraphicsChange && !readOnly && graphics.filter(g => !g.hidden && (g.startMs === undefined || !g.durationMs)).map(g =>
          <button key={g.id} type="button" className={button} onClick={() => {
            onGraphicsChange(graphics.map(row => row.id === g.id ? { ...row, startMs: position, durationMs: 5000 } : row));
            select(g.id, position);
          }}>توقيت الجرافيك عند المؤشر · {g.values[0]?.text || g.layer}</button>)}
        {selection && selected && <fieldset disabled={readOnly} className="grid min-w-0 grid-cols-2 gap-2 border-t border-slate-200 pt-2">
          <legend className="max-w-full truncate px-1">{sourceIndex.get(keyOf(selected))?.title ?? 'مصدر غير متاح'}</legend>
          <Seconds label="البداية بالثواني" value={selected.startMs} onChange={startMs => patch({ startMs })}/>
          <Seconds label="المدة بالثواني" min={0.001} value={selected.durationMs} onChange={durationMs => patch({ durationMs })}/>
          {movingSource(selected) && <Seconds label="القص من المصدر" value={selected.inMs} onChange={inMs => patch({ inMs })}/>}
          <label>طبقة المقطع<select className={field} value={selected.layer ?? 0} onChange={e => patch({ layer: Number(e.target.value) })}>
            {layers.map(n => <option key={n} value={n}>طبقة {n + 1}</option>)}
          </select></label>
        </fieldset>}
        {graphic && <fieldset disabled={!onGraphicsChange || readOnly} className="grid grid-cols-2 gap-2">
          <legend className="mb-1">جرافيك · الطبقة {graphic.layer}</legend>
          <Seconds label="دخول الجرافيك" value={graphic.startMs ?? 0} onChange={startMs => patchGraphic({startMs})}/>
          <Seconds label="مدة الجرافيك" min={0.001} value={graphic.durationMs ?? 0} onChange={durationMs => patchGraphic({durationMs})}/>
        </fieldset>}
      </div>
    </div>
    <div className="flex flex-wrap items-center gap-1">
      {!readOnly && <>
        <button type="button" className={button} disabled={!undo.length} title="تراجع عن تعديل المقاطع" aria-label="تراجع عن تعديل المقاطع"
          onClick={() => { pause(); setRedo(list => [...list, cues]); onChange(undo.at(-1)!); setUndo(undo.slice(0,-1)); }}><Undo2 size={16}/></button>
        <button type="button" className={button} disabled={!redo.length} title="إعادة تعديل المقاطع" aria-label="إعادة تعديل المقاطع"
          onClick={() => { pause(); setUndo(list => [...list, cues]); onChange(redo.at(-1)!); setRedo(redo.slice(0,-1)); }}><Redo2 size={16}/></button>
        <button type="button" className={button} disabled={!canSplit} onClick={() => {
          if (!canSplit) return;
          const id = crypto.randomUUID();
          change(splitCue(cues, selected, position, id)); setSelection(id);
        }}><Scissors size={16}/> تقسيم عند المؤشر</button>
        <button type="button" className={button + ' text-rose-700'} disabled={!selected} aria-label="إزالة المقطع من الشريط" title="إزالة المقطع من الشريط"
          onClick={() => { change(cues.filter(c => c !== selected)); setSelection(''); }}><Trash2 size={16}/></button>
      </>}
      <select aria-label="تكبير الشريط" className="ms-auto min-h-11 rounded-lg border border-slate-300 px-2 text-xs" value={zoom} onChange={e => setZoom(Number(e.target.value))}>
        {[1,2,4,8].map(n => <option key={n} value={n}>×{n}</option>)}
      </select>
    </div>
    {conflict && <p role="alert" className="text-sm font-bold text-rose-700">تداخل على مسار {conflict}. غيّر الطبقة أو وقت البداية.</p>}
    {missing && <p role="alert" className="text-sm text-amber-800">أحد المصادر غير متاح. راجع المرفقات أو أزل المقطع من الشريط.</p>}
    <div dir="ltr" className="max-w-full overflow-x-auto rounded-xl border border-slate-200 bg-slate-50 p-2">
      <div className="relative" style={{ width: zoom * 100 + '%' }}>
        <input type="range" dir="ltr" style={{ direction: 'ltr' }} aria-label="موضع المعاينة" aria-valuetext={montageTimecode(position)} className="block h-10 w-full cursor-pointer accent-blue-600"
          min={0} max={span} step={1} disabled={!duration} value={position} onChange={e => seek(e.target.valueAsNumber)}/>
        <div className="flex justify-between font-mono text-2xs text-slate-600">
          {[0, .25, .5, .75, 1].map(n => <span key={n}>{montageTimecode(span * n)}</span>)}
        </div>
        {tracks.map(([name, clips]) => <div key={name} className="mt-1">
          <div dir="rtl" className="sticky left-0 w-fit px-1 py-0.5 text-2xs font-bold text-slate-600">{name}</div>
          <div className="relative h-11 rounded-md bg-slate-200/60" onDragOver={e => {
            const moving = cues.find(c => c.id === drag.current?.id);
            const lane = cues.find(c => mediaTrack(c) === name);
            if (moving && lane && (moving.kind === 'audio') === (lane.kind === 'audio')) e.preventDefault();
          }} onDrop={e => {
            const move = drag.current;
            const moving = cues.find(c => c.id === move?.id);
            const lane = cues.find(c => mediaTrack(c) === name);
            if (!move || !moving || !lane || readOnly || (moving.kind === 'audio') !== (lane.kind === 'audio')) return;
            e.preventDefault(); drag.current = null;
            const rect = e.currentTarget.getBoundingClientRect();
            const startMs = Math.max(0, Math.round((e.clientX - move.x - rect.left) / rect.width * span));
            change(cues.map(c => c.id === move.id ? { ...c, startMs, layer: lane.layer ?? 0 } : c));
            select(move.id, startMs);
          }}>
            {clips.map(clip => <button key={clip.id} type="button" dir="rtl" aria-pressed={selection === clip.id}
              aria-label={`تحديد ${clip.graphic ? 'الجرافيك' : 'المقطع'} ${clip.label} عند ${montageTimecode(clip.start)}`}
              title={clip.label + ' · ' + montageTimecode(clip.start)} onClick={() => select(clip.id, clip.start)}
              draggable={!readOnly && !clip.graphic} onDragStart={e => {
                drag.current = { id: clip.id, x: e.clientX - e.currentTarget.getBoundingClientRect().left };
                e.dataTransfer.setData('text/plain', clip.id);
              }} onDragEnd={() => { drag.current = null; }}
              style={{ left: 100 * clip.start / span + '%', width: 100 * clip.length / span + '%' }}
              className={'absolute inset-y-0 truncate rounded-md border border-white/60 px-1 text-start text-xs font-bold text-white aria-pressed:ring-2 aria-pressed:ring-inset aria-pressed:ring-amber-300 ' +
                (clip.graphic ? 'bg-indigo-700' : name.startsWith('صوت') ? 'bg-emerald-700' : 'bg-cyan-800')}>{clip.label}</button>)}
          </div>
        </div>)}
        {duration > 0 && <div aria-hidden className="pointer-events-none absolute inset-y-6 bottom-0 z-10 w-0.5 bg-rose-500" style={{left: 100 * position / span + '%'}}/>}
      </div>
    </div>
    {!duration && <p className="text-center text-sm text-slate-600">الشريط فارغ. اختر مصدرًا وحدّد طبقة العرض.</p>}
  </section>;
}
