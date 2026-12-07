import { useEffect, useRef, useState } from 'react';
import type { MediaAsset } from '../../types';
import type { MediaProjectClip } from '../../shared/mediaProjects';

export interface PreviewRequest {
  id: string;
  sourceMs: number;
  autoplay: boolean;
  sequence?: boolean;
}

export function MontagePreview({ asset, clip, request, onFrame, onTransport, onEnd }: {
  asset: MediaAsset;
  clip: MediaProjectClip;
  request: PreviewRequest;
  onFrame: (sourceMs: number) => void;
  onTransport: (playing: boolean) => void;
  onEnd: () => void;
}) {
  const player = useRef<HTMLMediaElement | null>(null);
  const ended = useRef(false);
  const requestedSeek = useRef<number | undefined>(undefined);
  const [error, setError] = useState('');
  const Element = asset.mediaType === 'AUDIO' ? 'audio' : 'video';
  const title = asset.title || asset.fileName;
  const applyRequest = (media: HTMLMediaElement) => {
    ended.current = false;
    if (Number.isFinite(media.duration) && (clip.startMs >= media.duration * 1000 || clip.endMs > media.duration * 1000 + 1)) {
      media.pause();
      setError('راجع توقيت القص. يقع خارج مدة الملف.');
      return;
    }
    setError('');
    media.pause();
    requestedSeek.current = request.sourceMs;
    media.currentTime = request.sourceMs / 1000;
    onFrame(request.sourceMs);
    if (request.autoplay) void media.play().catch(() => {});
  };
  useEffect(() => {
    const media = player.current;
    if (media && media.readyState > 0) applyRequest(media);
    // Each seek, play command or edited range is an explicit new request.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [request, clip.startMs, clip.endMs]);

  const finish = () => {
    if (ended.current) return;
    ended.current = true;
    onEnd();
  };

  return <div className="min-w-0 space-y-2">
    <Element ref={element => { player.current = element; }} controls playsInline preload="metadata"
      className={Element === 'video' ? 'theme-fixed max-h-[min(32dvh,26rem)] w-full rounded-lg bg-slate-950 object-contain' : 'w-full'}
      aria-label={title} src={asset.fileUrl || asset.url}
      onError={() => setError('تعذّر تشغيل هذا الملف.')}
      onLoadedMetadata={event => applyRequest(event.currentTarget)}
      onPlay={event => {
        const media = event.currentTarget;
        if (error) { media.pause(); return; }
        ended.current = false;
        onTransport(true);
        const time = Math.round(media.currentTime * 1000);
        if (time < clip.startMs || time >= clip.endMs) media.currentTime = clip.startMs / 1000;
      }}
      onPause={() => onTransport(false)}
      onEnded={() => { onTransport(false); finish(); }}
      onSeeked={event => {
        const position = Math.round(event.currentTarget.currentTime * 1000);
        const target = requestedSeek.current;
        if (target !== undefined && Math.abs(position - target) > 120) return;
        requestedSeek.current = undefined;
        onFrame(target ?? position);
      }}
      onTimeUpdate={event => {
        const media = event.currentTarget;
        if (media.paused) return;
        const position = Math.round(media.currentTime * 1000);
        onFrame(position);
        if (position >= clip.endMs) {
          media.pause();
          finish();
        }
      }}
      />
    {error && <p role="alert" className="text-sm text-rose-800">{error}</p>}
  </div>;
}
