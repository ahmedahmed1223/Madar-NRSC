import { useEffect, useRef, useState } from 'react';
import type { StoryOgrafCue } from '../../shared/ografStory';

const templateModules = {
  'madar.person.v1': [ 'madar-preview-person', () => import('../../../scripts/graphics-lab/templates/person.mjs') ],
  'madar.place.v1': [ 'madar-preview-place', () => import('../../../scripts/graphics-lab/templates/place.mjs') ],
  'madar.intro.v1': [ 'madar-preview-intro', () => import('../../../scripts/graphics-lab/templates/intro.mjs') ],
  'madar.notice.v1': [ 'madar-preview-notice', () => import('../../../scripts/graphics-lab/templates/notice.mjs') ],
} as const;

type TrustedGraphic = HTMLElement & {
  load(params: { data: { title: string; subtitle: string }; renderType: 'realtime'; renderCharacteristics: { resolution: { width: number; height: number }; frameRate: number; accessToPublicInternet: boolean } }): Promise<unknown>;
  playAction(params: { goto: number; skipAnimation: boolean }): Promise<unknown>;
  stopAction(params: { skipAnimation: boolean }): Promise<unknown>;
  dispose(): Promise<unknown>;
};

export function StoryOgrafPreview({ mediaUrl, cue }: { mediaUrl: string; cue: StoryOgrafCue }) {
  const video = useRef<HTMLVideoElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [error, setError] = useState('');
  const [ready, setReady] = useState(false);
  const [metadataReady, setMetadataReady] = useState(false);
  const [duration, setDuration] = useState(0);
  const [position, setPosition] = useState(0);
  const [paused, setPaused] = useState(true);
  const clock = (seconds: number) => Math.floor(seconds / 60) + ':' + String(Math.floor(seconds) % 60).padStart(2, '0');
  const { templateId, title, subtitle, inMs, outMs } = cue;

  useEffect(() => {
    const viewport = surface.current;
    const canvas = stage.current;
    if (!viewport || !canvas) return;
    const resize = () => { canvas.style.transform = `scale(${viewport.clientWidth / 1920})`; };
    const observer = new ResizeObserver(resize);
    observer.observe(viewport);
    resize();
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    const media = video.current;
    const canvas = stage.current;
    const entry = Object.hasOwn(templateModules, templateId) ? templateModules[templateId as keyof typeof templateModules] : null;
    if (!media || !canvas || !entry) return;
    let graphic: TrustedGraphic | undefined;
    let cancelled = false;
    let readyToDraw = false;
    let visible = false;
    let frame = 0;
    setReady(false);
    setError('');

    const update = () => {
      if (!readyToDraw || !graphic || cancelled) return;
      const now = media.currentTime * 1000;
      const next = !media.ended && now >= inMs && now < outMs;
      if (next === visible) return;
      visible = next;
      const result = next
        ? graphic.playAction({ goto: 0, skipAnimation: true })
        : graphic.stopAction({ skipAnimation: true });
      void result.catch(() => {
        if (!cancelled) setError('تعذّر عرض الشارة عند هذا التوقيت.');
      });
    };
    const events = ['timeupdate', 'seeking', 'seeked', 'loadeddata', 'pause', 'ended'];
    for (const event of events) media.addEventListener(event, update);

    void entry[1]().then(async ({ default: constructor }) => {
      if (cancelled) return;
      if (!customElements.get(entry[0])) customElements.define(entry[0], constructor);
      graphic = document.createElement(entry[0]) as TrustedGraphic;
      canvas.replaceChildren(graphic);
      await graphic.load({
        data: { title, subtitle }, renderType: 'realtime',
        renderCharacteristics: { resolution: { width: 1920, height: 1080 }, frameRate: 25, accessToPublicInternet: false },
      });
      if (cancelled) return;
      readyToDraw = true;
      setReady(true);
      update();
      const draw = () => {
        update();
        if (!cancelled) frame = media.requestVideoFrameCallback(draw);
      };
      if ('requestVideoFrameCallback' in media) frame = media.requestVideoFrameCallback(draw);
    }).catch(() => {
      if (!cancelled) setError('تعذّر تحميل قالب OGraf المحلي.');
    });

    return () => {
      cancelled = true;
      if (frame) media.cancelVideoFrameCallback(frame);
      for (const event of events) media.removeEventListener(event, update);
      if (graphic) {
        void graphic.dispose().catch(() => {});
        graphic.remove();
      }
    };
  }, [templateId, title, subtitle, inMs, outMs, mediaUrl]);

  return <div className="space-y-2" aria-label="معاينة OGraf خارج الهواء">
    <div ref={surface} className="theme-fixed relative aspect-video overflow-hidden rounded-xl bg-slate-950">
      <video ref={video} src={mediaUrl} disablePictureInPicture disableRemotePlayback
        playsInline preload="metadata" aria-label="فيديو معاينة OGraf"
        onLoadedMetadata={event => {
          const length = event.currentTarget.duration;
          setMetadataReady(Number.isFinite(length) && length > 0);
          setDuration(Number.isFinite(length) ? length : 0);
        }}
        onTimeUpdate={event => setPosition(event.currentTarget.currentTime)}
        onPlay={() => setPaused(false)} onPause={() => setPaused(true)} onEnded={() => setPaused(true)}
        onError={() => setError('تعذر فتح ملف الفيديو من المكتبة. تحقّق من صلاحية الوصول والترميز.')}
        className="absolute inset-0 size-full object-contain" />
      <div ref={stage} dir="ltr" className="pointer-events-none absolute start-0 top-0 h-[1080px] w-[1920px] origin-top-left" />
    </div>
    <div className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-2">
      <button type="button" disabled={!metadataReady || !!error} className="min-h-11 rounded-lg border border-slate-300 px-3 text-xs font-bold text-blue-700 disabled:opacity-50"
        onClick={() => {
          const media = video.current;
          if (!media) return;
          if (media.paused || media.ended) void media.play().catch(() => setError('تعذّر تشغيل فيديو المعاينة.'));
          else media.pause();
        }}>{paused ? 'تشغيل المعاينة' : 'إيقاف المعاينة مؤقتًا'}</button>
      <input aria-label="موضع معاينة القصة" aria-valuetext={clock(position)} dir="ltr" aria-disabled={!metadataReady || !!error}
        type="range" min={0} max={duration || 1} step={0.05} value={position}
        disabled={!metadataReady || !!error} className="min-h-11 w-full min-w-0 accent-blue-600"
        onChange={event => {
          const media = video.current;
          if (!media) return;
          media.currentTime = event.currentTarget.valueAsNumber;
          setPosition(media.currentTime);
        }} />
      <span dir="ltr" className="whitespace-nowrap text-xs tabular-nums text-slate-600">{clock(position)} / {clock(duration)}</span>
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="text-slate-600">معاينة فقط · خارج الهواء</span>
      <button type="button" disabled={!ready || !metadataReady || !!error} className="min-h-11 rounded-lg border border-slate-300 px-3 font-bold text-blue-700 disabled:opacity-50"
        onClick={() => {
          const media = video.current;
          if (!media || media.readyState < 1) return;
          media.pause();
          media.currentTime = inMs / 1000;
        }}>اذهب إلى بداية الشارة</button>
    </div>
    {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
  </div>;
}
