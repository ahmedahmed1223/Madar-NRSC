import { useEffect, useRef, useState } from 'react';
import { Headphones, Loader2, MonitorPlay, RotateCcw, Volume2, VolumeX } from 'lucide-react';
import type { NewsMediaCue } from '../../shared/newsMediaTimeline';
import type { OgrafInstance } from '../../shared/ografInstances';
import { useDefinitions } from '../bulletins/OgrafInstancesEditor';
import { GraphicsCanvas } from '../media/GraphicsCanvas';

export type TimelineSource = {
  kind: NewsMediaCue['kind'];
  sourceId: string;
  title: string;
  url?: string;
  seconds?: number;
};

type PreviewProps = {
  cues: NewsMediaCue[];
  sources: TimelineSource[];
  graphics: OgrafInstance[];
  position: number;
  playing: boolean;
  onPause: () => void;
  onSeek: (ms: number) => void;
};

function previewUrl(value?: string) {
  if (!value || !/^(?:https?:\/\/|\/)(?!\/)[^\s\\]+$/i.test(value)) return null;
  try {
    const url = new URL(value, window.location.origin);
    if (url.username || url.password) return null;
    if (url.origin === window.location.origin) return url;
    return url.protocol === 'https:' ? url : null;
  } catch { return null; }
}

const notice = 'absolute inset-x-2 top-2 z-10 mx-auto w-fit max-w-[95%] rounded-lg bg-slate-950/95 px-3 py-1.5 text-xs text-white';

function Clip({ cue, source, url, playing, position, onPause, onSeek, muted }: Pick<PreviewProps, 'playing' | 'position' | 'onPause' | 'onSeek'> & {
  cue: NewsMediaCue; source: TimelineSource; url: string; muted: boolean;
}) {
  const media = useRef<HTMLMediaElement | null>(null);
  const [duration, setDuration] = useState<number>();
  const [waiting, setWaiting] = useState(true);
  const [failed, setFailed] = useState(false);
  const [blocked, setBlocked] = useState(false);
  const audio = cue.kind === 'audio';
  const timed = audio || cue.kind === 'video';
  const seconds = (cue.inMs + position - cue.startMs) / 1000;
  const outside = duration !== undefined && Number.isFinite(duration) && seconds >= duration;
  const Element = audio ? 'audio' : 'video';
  const pause = useRef(onPause);
  useEffect(() => { pause.current = onPause; }, [onPause]);

  // The timeline owns the clock. Avoid seeking on each animation frame while a clip plays.
  useEffect(() => {
    const node = media.current;
    if (!node || duration === undefined || failed || outside || (playing && node.seeking)) return;
    if (Math.abs(node.currentTime - seconds) > (playing ? 0.25 : 0.001)) node.currentTime = seconds;
  }, [duration, failed, outside, seconds, playing]);

  useEffect(() => {
    const node = media.current;
    if (!node || !playing || duration === undefined || failed || outside) return;
    let active = true;
    setBlocked(false);
    void node.play().catch(() => {
      if (!active) return;
      setBlocked(true);
      pause.current();
    });
    return () => { active = false; node.pause(); };
  }, [playing, duration, failed, outside]);

  if (failed || outside) return <span role="status" className={notice}>
    {outside ? 'الموضع يتجاوز مدة الملف. راجع توقيت القص.' : 'تعذّرت معاينة المادة. تحقّق من الرابط أو صيغة الملف.'}
    {outside && cue.inMs / 1000 < duration && <button type="button" className="inline-flex min-h-11 items-center gap-1 px-2 underline"
      onClick={() => { onPause(); onSeek(cue.startMs); }}><RotateCcw size={14} aria-hidden />بداية المقطع</button>}
  </span>;
  return <>
    {timed ? <Element ref={node => { media.current = node; }} src={url} aria-label={source.title}
      className={audio ? 'hidden' : 'absolute inset-0 size-full object-contain'} playsInline preload="auto" muted={muted}
      onLoadedMetadata={e => setDuration(e.currentTarget.duration)} onCanPlay={() => setWaiting(false)}
      onWaiting={() => setWaiting(true)} onError={() => setFailed(true)} />
      : <img src={url} alt={source.title} referrerPolicy="no-referrer" className="absolute inset-0 size-full object-contain"
          onLoad={() => setWaiting(false)} onError={() => setFailed(true)} />}
    {blocked ? <span role="status" className={notice}>اضغط تشغيل للسماح بالمعاينة.</span>
      : waiting && <span role="status" className={notice}><Loader2 className="inline motion-safe:animate-spin" size={14} aria-hidden /> جارٍ تجهيز المادة…</span>}
  </>;
}

export function NewsTimelinePreview({ cues, sources, graphics, position, playing, onPause, onSeek }: PreviewProps) {
  const [allowed, setAllowed] = useState<string[]>([]);
  const [muted, setMuted] = useState(true);
  const active = cues.filter(cue => cue.startMs <= position && position < cue.startMs + cue.durationMs)
    .sort((a, b) => (a.layer ?? 0) - (b.layer ?? 0)).map(cue => {
    const source = sources.find(s => s.kind === cue.kind && s.sourceId === cue.sourceId);
    const url = previewUrl(source?.url);
    const needsApproval = url && url.origin !== window.location.origin && !allowed.includes(url.href);
    return { cue, source, url, needsApproval };
  });
  const visuals = active.filter(entry => entry.cue.kind !== 'audio');
  const audioTitles = active.filter(entry => entry.cue.kind === 'audio' && entry.url)
    .map(entry => entry.source?.title).join(' · ');
  const hasSound = cues.some(cue => cue.kind === 'audio' || cue.kind === 'video');
  const blocked = active.find(item => item.needsApproval)?.url;
  useEffect(() => { if (playing && blocked) onPause(); }, [playing, blocked?.href, onPause]);

  const timed = graphics.filter(item => !item.hidden && item.startMs !== undefined && item.durationMs);
  const { definitions } = useDefinitions(timed.map(item => item.reference));
  const overlays = timed.filter(item => item.startMs! <= position && position < item.startMs! + item.durationMs!)
    .sort((a, b) => a.layer - b.layer);
  const animate = typeof window !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches &&
    !document.documentElement.classList.contains('reduce-motion');
  return <div role="group" aria-label="معاينة الشريط الزمني" dir="rtl"
    className="theme-fixed relative isolate mx-auto aspect-video w-full max-w-[92vh] overflow-hidden rounded-xl bg-slate-950 text-white">
    {!active.length && !overlays.length && <div className="absolute inset-0 grid place-content-center justify-items-center gap-2 text-xs text-slate-300">
      <MonitorPlay aria-hidden size={24} />لا مادة في هذا الموضع
    </div>}
    {active.map(entry => {
      const { cue, source, url, needsApproval } = entry;
      const tile = visuals.indexOf(entry) - 1;
      // The lowest active picture fills the frame. Leave it visible beneath up to seven inserts.
      return <div key={cue.id} data-layer={cue.layer ?? 0}
        className={tile < 0 ? 'absolute inset-0' : 'absolute aspect-video w-[30%] overflow-hidden rounded-md bg-black ring-1 ring-white/70'}
        style={tile < 0 ? undefined : { right: 2 + (tile % 3) * 33 + '%', top: 2 + Math.floor(tile / 3) * 33 + '%' }}>
        {!source || !url ? <span className={notice}>لا يوجد رابط تشغيل صالح لهذه المادة.</span>
          : !needsApproval && <Clip key={url.href} cue={cue} source={source} url={url.href} muted={muted}
              playing={playing && !blocked} position={position} onPause={onPause} onSeek={onSeek} />}
      </div>;
    })}
    {overlays.map(item => {
      const definition = definitions[item.reference.candidateId + ':' + item.reference.revision];
      const doc = definition?.document;
      return doc?.aspectRatio === '16:9' && doc.layers.length && doc.layers.every(layer => layer.kind !== 'image')
        ? <div key={item.id} className="pointer-events-none absolute inset-0">
            <GraphicsCanvas transparent document={doc} values={item.values} animate={animate}
              timeMs={Math.min(position - item.startMs!, Math.max(...doc.layers.map(l => l.endMs)) - 1)} />
          </div>
        : <div key={item.id} className="relative mx-2 mt-2 rounded-md bg-slate-900/95 p-2 text-xs">
            <span className="text-sky-200">{definition === undefined ? 'جارٍ تحميل القالب…' : 'معاينة نصية'} · الطبقة {item.layer}</span>
            <p dir="auto" className="line-clamp-2 [overflow-wrap:anywhere]">{item.values.map(v => v.text).join(' · ')}</p>
          </div>;
    })}
    {audioTitles && !blocked && <span className="absolute bottom-2 left-14 right-2 z-10 flex w-fit max-w-[70%] items-center gap-2 rounded-lg bg-black/75 px-2 py-1 text-xs text-white">
      <Headphones className="shrink-0" size={14} aria-hidden /><bdi className="truncate" title={audioTitles}>{audioTitles}</bdi>
    </span>}
    {hasSound && !blocked && <button type="button" aria-label={muted ? 'تشغيل صوت المعاينة' : 'كتم صوت المعاينة'}
      title={muted ? 'تشغيل صوت المعاينة' : 'كتم صوت المعاينة'} onClick={() => setMuted(value => !value)}
      className="absolute bottom-1 left-1 z-10 grid size-11 place-items-center rounded-full bg-black/75 text-white hover:bg-black">
      {muted ? <VolumeX aria-hidden size={18} /> : <Volume2 aria-hidden size={18} />}
    </button>}
    {blocked && <div className="absolute inset-0 z-20 grid place-content-center justify-items-center gap-1 bg-slate-950/95 p-2 text-center text-xs">
      <p>تتطلب المعاينة الاتصال بموقع خارجي</p>
      <bdi dir="ltr" className="max-w-full truncate font-mono">{blocked.host}</bdi>
      <button type="button" className="min-h-11 rounded-lg bg-white px-3 font-bold text-slate-950"
        onClick={() => setAllowed(previous => [...previous, blocked.href])}>السماح بمعاينة هذا الرابط</button>
    </div>}
  </div>;
}
