import { AlertCircle, Circle, LoaderCircle, Play, RefreshCw } from 'lucide-react';
import { action, stage } from './styles';
import { useEffect, useRef, useState } from 'react';
import type { MonitorChannel } from '../../shared/monitorRoom';

const STATUSES = {
  loading: 'جارٍ الاتصال',
  playing: 'بث مباشر',
  frozen: 'تجمّد الفيديو منذ 15 ثانية أو أكثر',
  paused: 'متوقف يدويًا',
  waiting: 'جارٍ استعادة الاتصال',
  error: 'تعذّر تشغيل البث. تحقّق من الرابط أو أعد المحاولة.',
  unsupported: 'هذا المتصفح لا يدعم تشغيل HLS. يمكنك فتح المصدر مباشرة.',
  gesture: 'اضغط «تشغيل البث» داخل المشغّل',
  idle: 'متوقف',
} as const;
type Status = keyof typeof STATUSES;

export function MonitorPlayer({ channel, muted, onStatus, onPlayback }: {
  channel: MonitorChannel;
  muted: boolean;
  onStatus?: (playing: boolean) => void;
  onPlayback?: (playing: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<Status>('loading');
  const [outage, setOutage] = useState(0);
  const [attempt, setAttempt] = useState(0);
  const sequence = useRef(0);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;
  const playbackRef = useRef(onPlayback);
  playbackRef.current = onPlayback;
  const evidence = useRef<boolean | undefined>(undefined);

  useEffect(() => {
    if (status === 'loading') evidence.current = undefined;
    if (status !== 'playing' && status !== 'frozen' && status !== 'error') return;
    const playing = status === 'playing';
    if (evidence.current === playing) return;
    evidence.current = playing;
    playbackRef.current?.(playing);
  }, [status]);

  useEffect(() => {
    const handle = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null') return;
      if (event.data?.kind === 'monitor-ready') setReady(true);
      if (event.data?.kind === 'monitor-status' && event.data.sequence === sequence.current &&
        Object.hasOwn(STATUSES, event.data.value)) {
        const next = event.data.value as Status;
        setStatus(next);
        if (next === 'loading') setOutage(0);
        if (next === 'playing' && Number.isSafeInteger(event.data.outage)) setOutage(event.data.outage);
        onStatusRef.current?.(next === 'playing');
      }
    };
    window.addEventListener('message', handle);
    return () => window.removeEventListener('message', handle);
  }, []);

  useEffect(() => {
    if (ready) return;
    const timeout = setTimeout(() => setStatus('error'), 12000);
    return () => clearTimeout(timeout);
  }, [ready, attempt]);

  useEffect(() => {
    if (!ready) return;
    frame.current?.contentWindow?.postMessage({
      kind: 'monitor-command', url: channel.url, format: channel.format,
      muted, playing: true, sequence: ++sequence.current,
    }, '*');
  }, [channel.url, channel.format, muted, ready]);

  function reconnect() {
    setStatus('loading');
    setReady(false);
    setAttempt(current => current + 1);
  }

  const unavailable = status === 'error' || status === 'unsupported';
  const waiting = status === 'loading' || status === 'waiting';
  const Icon = unavailable ? AlertCircle : waiting ? LoaderCircle : status === 'playing' ? Play : Circle;
  return <>
    <iframe
      key={attempt}
      ref={frame}
      title={'بث ' + channel.name}
      src="/api/v1/monitor-player/"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onLoad={() => frame.current?.contentWindow?.postMessage({ kind: 'monitor-ping' }, '*')}
      allow="autoplay *; fullscreen *; picture-in-picture *"
      allowFullScreen
      className={stage + ' block border-0'}
    />
    <div className="flex flex-wrap items-center justify-between gap-1.5 border-b border-slate-200 bg-slate-50 px-3 py-1.5">
      <p role="status" aria-label={'حالة ' + channel.name} className={'flex min-w-0 items-center gap-2 text-sm font-semibold ' +
        (unavailable ? 'text-rose-800' : status === 'playing' ? 'text-red-700' : 'text-slate-700')}>
        <Icon size={15} aria-hidden="true" className={waiting ? 'shrink-0 motion-safe:animate-spin' : 'shrink-0'} />
        {STATUSES[status]}
        {status === 'playing' && outage > 0 && ` · آخر انقطاع ${outage} ثانية`}
      </p>
      <button type="button" className={action + ' min-w-11 px-2'} title="إعادة الاتصال" aria-label={'إعادة اتصال ' + channel.name}
        onClick={reconnect}><RefreshCw size={17} aria-hidden="true" />{unavailable && 'إعادة الاتصال'}</button>
    </div>
  </>;
}
