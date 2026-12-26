import { useEffect, useRef, useState } from 'react';
import { MonitorPlay, Pause, Play, RotateCcw } from 'lucide-react';
import type { GraphicsLibraryItem } from '../../services/graphicsStudioDraftsApi';
import type { OgrafInstance, PrimaryTiming } from '../../shared/ografInstances';
import { ografCanvasSizes } from '../../shared/ografTemplateDocument';
import { GraphicsCanvas } from '../media/GraphicsCanvas';
import type { ApprovedDefinition } from './ApprovedOgrafFields';
import { graphicTime, type GraphicVideo } from './ografInstanceDraft';
import { OgrafTimingTrack, type ChangeTiming } from './OgrafTimingTrack';

export type StoryGraphicsWorkspace = { uploadId?: string; editClip?: () => void; videos?: GraphicVideo[] };
type Props = {
  workspace: StoryGraphicsWorkspace;
  items: OgrafInstance[];
  selected?: OgrafInstance;
  definition?: ApprovedDefinition | null;
  duration?: number;
  primaryTiming?: PrimaryTiming;
  onSelect: (id: string) => void;
  onTiming?: ChangeTiming;
  list?: GraphicsLibraryItem[];
  standalone?: boolean;
};

const clock = (ms: number) => String(Math.floor(ms / 60000)).padStart(2, '0') + ':' +
  ((ms % 60000) / 1000).toFixed(3).slice(0, -1).padStart(5, '0');

export function StoryGraphicsPreview(props: Props) {
  const [choice, setChoice] = useState('');
  const { videos, uploadId } = props.workspace;
  const chosen = videos?.find(video => video.uploadId === choice);
  const source = videos ? chosen?.uploadId : uploadId;
  return <>
    {!!videos?.length && <label className="block min-w-0 space-y-1 font-bold">
      فيديو للمعاينة فقط
      <select className="block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2 text-slate-900"
        value={source || ''} onChange={e => setChoice(e.target.value)}>
        <option value="">بدون فيديو</option>
        {videos.map(video => <option key={video.uploadId} value={video.uploadId}>
          {video.label}{video.seconds ? ' · ' + video.seconds + ' ث' : ''}
        </option>)}
      </select>
    </label>}
    <Player key={source || ''} {...props} workspace={{ ...props.workspace, uploadId: source }} />
  </>;
}

function Player({ workspace, items, selected, definition, duration, primaryTiming, onSelect, onTiming, list, standalone }: Props) {
  const video = useRef<HTMLVideoElement>(null);
  const [videoMs, setVideoMs] = useState(0);
  const [failed, setFailed] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [position, setPosition] = useState(0);
  const offset = useRef(0);
  const source = !failed && workspace.uploadId && /^[a-zA-Z0-9_-]+$/.test(workspace.uploadId)
    ? '/api/v1/media/files/' + encodeURIComponent(workspace.uploadId) : undefined;
  const doc = definition?.document;
  const ratio = doc?.aspectRatio ?? '16:9';
  const { width, height } = ografCanvasSizes[ratio];
  const start = Math.max(0, selected?.startMs || 0);
  const animation = doc ? Math.max(...doc.layers.map(layer => layer.endMs)) : 0;
  const limit = Math.min(videoMs || Infinity, duration ? duration * 1000 : Infinity);
  const length = Math.max(0, Math.min(selected?.durationMs || animation || 5000, limit - start));
  const seek = (ms: number) => {
    const media = video.current;
    if (media && media.readyState) media.currentTime = (start + ms) / 1000;
    offset.current = ms;
    setPosition(ms);
  };
  useEffect(() => {
    video.current?.pause();
    setPlaying(false);
    seek(0);
  }, [selected?.id, selected?.hidden, start, length, source]);
  useEffect(() => {
    if (!playing) return;
    const media = video.current;
    const origin = performance.now() - offset.current;
    let frame = 0;
    const tick = () => {
      const elapsed = Math.max(0, Math.round(media ? media.currentTime * 1000 - start : performance.now() - origin));
      offset.current = Math.min(elapsed, length);
      setPosition(offset.current);
      if (elapsed >= length || media?.ended) {
        media?.pause();
        setPlaying(false);
      } else frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [playing, start, length]);
  const toggle = () => {
    if (playing) { video.current?.pause(); setPlaying(false); return; }
    if (position < 0 || position >= length || video.current?.ended) seek(0);
    if (video.current) {
      const media = video.current;
      void media.play().catch(() => { if (media === video.current && media.error) setFailed(true); });
    } else setPlaying(true);
  };
  const issue = !selected ? 'أضف ظهورًا من المكتبة المعتمدة لمعاينته هنا.'
    : selected.hidden ? 'هذا الظهور مخفي. أظهره لمعاينته فوق الفيديو.'
    : !length ? 'راجع وقت الدخول ومدة الفيديو.'
    : !doc ? definition === null ? 'تعذّر تحميل تعريف القالب.' : definition ? 'استخدم بروفة القالب الخارجي في بيانات الظهور.' : 'المعاينة بانتظار تعريف القالب.' : '';
  const localMs = Math.min(length, Math.max(0, position));
  const absoluteMs = Math.max(0, start + position);
  const timelineEnd = Number.isFinite(limit) && limit > 0 ? Math.min(86_400_000, Math.floor(limit)) : undefined;
  const bounded = !!selected?.durationMs && timelineEnd && selected.durationMs + start > timelineEnd;
  return <section aria-label="معاينة الظهور المحدد" className="min-w-0 space-y-2">
    <div className="overflow-hidden rounded-xl border border-slate-200 bg-white dark:bg-slate-900">
      <h3 className="flex items-center gap-2 p-3 text-sm font-bold"><MonitorPlay size={16} aria-hidden />
        {source ? 'معاينة فوق الفيديو' : 'معاينة الظهور'}<bdi dir="ltr" className="ms-auto text-xs">{ratio}</bdi>
      </h3>
      <div className="relative mx-auto overflow-hidden bg-slate-900" style={{ aspectRatio: width + '/' + height, maxWidth: width / height * 52 + 'vh' }}>
        {source && <video ref={video} src={source} playsInline muted preload="metadata" aria-label="فيديو المادة"
          className="absolute inset-0 size-full object-contain"
          onLoadedMetadata={event => {
            const media = event.currentTarget;
            if (!Number.isFinite(media.duration) || media.duration <= 0) { setFailed(true); return; }
            setVideoMs(Math.floor(media.duration * 1000));
            media.currentTime = Math.min(media.duration, start / 1000);
          }}
          onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)} onEnded={() => { setPosition(length); setPlaying(false); }}
          onError={() => { setFailed(true); setPlaying(false); setVideoMs(0); }} />}
        {!issue && selected && doc && position >= 0 && position < length && <GraphicsCanvas transparent document={doc}
          values={selected.values} timeMs={Math.min(position, animation - 1)}
          animate={(playing || position > 0) && typeof window !== 'undefined' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches} />}
        <span className="absolute start-3 top-3 rounded bg-slate-950/80 px-2 py-1 text-white">بروفة</span>
        {issue && <p className="absolute inset-x-3 top-1/2 -translate-y-1/2 rounded bg-slate-950/80 p-3 text-center text-white">{issue}</p>}
      </div>
      <div dir="ltr" className="flex min-w-0 items-center gap-1 px-2 tabular-nums">
        <button type="button" className="grid size-11 place-items-center" disabled={!!issue || (!!source && !videoMs)}
          aria-label={playing ? 'إيقاف معاينة الظهور مؤقتًا' : 'تشغيل معاينة الظهور'} onClick={toggle}>
          {playing ? <Pause size={17}/> : <Play size={17}/>}
        </button>
        <span>{clock(localMs)}</span>
        <input type="range" dir="ltr" style={{ direction: 'ltr' }} className="min-w-0 flex-1 accent-teal-700" aria-label="موضع معاينة الظهور"
          disabled={!!issue || (!!source && !videoMs)} min={0} max={length} step={1} value={localMs}
          onChange={e => { video.current?.pause(); setPlaying(false); seek(e.target.valueAsNumber); }} />
        <span>{clock(length)}</span>
        <button type="button" className="grid size-11 place-items-center" disabled={!!issue}
          aria-label="إعادة معاينة الظهور للبداية" onClick={() => { video.current?.pause(); setPlaying(false); seek(0); }}>
          <RotateCcw size={16}/>
        </button>
      </div>
      {!source && selected && <p className="px-3 pb-2">{failed ? 'تعذّر تشغيل الفيديو. تظهر معاينة القالب وحده.' : 'تظهر المعاينة من دون فيديو.'}
        {workspace.editClip && <button type="button" className="ms-2 font-bold text-blue-800 underline" onClick={workspace.editClip}>إدارة فيديو المادة</button>}
      </p>}
      {source && timelineEnd && videoMs > 0 && <div className="space-y-1 border-t border-slate-200 p-2">
        <label className="block">موضع الفيديو <bdi dir="ltr">{clock(absoluteMs)} / {clock(timelineEnd)}</bdi>
          <input type="range" dir="ltr" style={{ direction: 'ltr' }} className="block h-9 w-full accent-teal-700"
            min={0} max={timelineEnd} step={1} value={Math.min(absoluteMs, timelineEnd)}
            onChange={e => { video.current?.pause(); setPlaying(false); seek(e.target.valueAsNumber - start); }} />
        </label>
        {onTiming && selected && <div className="flex flex-wrap gap-2">
          <button type="button" className="min-h-10 font-bold text-blue-800 disabled:opacity-50" disabled={absoluteMs >= timelineEnd}
            onClick={() => onTiming(selected.id, { startMs: absoluteMs, durationMs: Math.min(selected.durationMs || 5000, timelineEnd - absoluteMs) })}>
            ضبط الدخول هنا
          </button>
          <button type="button" className="min-h-10 font-bold text-blue-800 disabled:opacity-50" disabled={absoluteMs <= start || absoluteMs > timelineEnd}
            onClick={() => onTiming(selected.id, { startMs: start, durationMs: absoluteMs - start })}>ضبط الخروج هنا</button>
        </div>}
        {!!bounded && <p role="status" className="text-amber-800">يتجاوز الظهور مدة الفيديو. تنتهي المعاينة عند آخر إطار متاح.</p>}
      </div>}
    </div>
    {selected && !standalone && <div className="rounded-xl border border-slate-200 bg-white p-3 dark:bg-slate-900">
      <h3 className="mb-2 flex flex-wrap justify-between gap-2 font-bold">توقيت الظهور <span>طبقة {selected.layer} · {graphicTime(selected)}</span></h3>
      <OgrafTimingTrack items={items} selected={selected} primaryTiming={primaryTiming} limitMs={timelineEnd} currentMs={absoluteMs} onSelect={onSelect} onTiming={onTiming} />
      <div className="flex flex-wrap gap-1">
        {items.map((item, i) => {
          if (!item.hidden && item.startMs !== undefined && item.durationMs) return null;
          const template = list?.find(row => row.id === item.reference.candidateId && row.revision === item.reference.revision);
          return <button key={item.id} type="button" aria-pressed={item === selected} onClick={() => onSelect(item.id)}
            className="min-w-0 flex-1 basis-24 truncate rounded-md bg-slate-100 px-2 text-slate-800 aria-pressed:bg-teal-700 aria-pressed:text-white"
            title={graphicTime(item)}>{i + 1}. {template?.name || 'مراجعة ' + item.reference.revision}{item.hidden && ' · مخفي'}</button>;
        })}
      </div>
    </div>}
  </section>;
}
