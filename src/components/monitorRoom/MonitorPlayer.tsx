import { useEffect, useRef, useState } from 'react';
import type { MonitorChannel } from '../../shared/monitorRoom';

const STATUSES = {
  loading: 'جارٍ الاتصال',
  playing: 'بث مباشر',
  waiting: 'جارٍ استعادة الاتصال',
  error: 'تعذّر تشغيل البث. تحقّق من الرابط أو أعد المحاولة.',
  unsupported: 'هذا المتصفح لا يدعم تشغيل HLS. يمكنك فتح المصدر مباشرة.',
  gesture: 'اضغط «تشغيل البث» داخل المشغّل',
  idle: 'متوقف',
} as const;
type Status = keyof typeof STATUSES;

export function MonitorPlayer({ channel, muted, onStatus }: {
  channel: MonitorChannel;
  muted: boolean;
  onStatus?: (playing: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [ready, setReady] = useState(false);
  const [status, setStatus] = useState<Status>('loading');
  const sequence = useRef(0);
  const onStatusRef = useRef(onStatus);
  onStatusRef.current = onStatus;

  useEffect(() => {
    const handle = (event: MessageEvent) => {
      if (event.source !== frame.current?.contentWindow || event.origin !== 'null') return;
      if (event.data?.kind === 'monitor-ready') setReady(true);
      if (event.data?.kind === 'monitor-status' && event.data.sequence === sequence.current &&
        Object.hasOwn(STATUSES, event.data.value)) {
        const next = event.data.value as Status;
        setStatus(next);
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
  }, [ready]);

  useEffect(() => {
    if (!ready) return;
    frame.current?.contentWindow?.postMessage({
      kind: 'monitor-command', url: channel.url, format: channel.format,
      muted, playing: true, sequence: ++sequence.current,
    }, '*');
  }, [channel.url, channel.format, muted, ready]);

  return <>
    <iframe
      ref={frame}
      title={'بث ' + channel.name}
      src="/api/v1/monitor-player/"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      onLoad={() => frame.current?.contentWindow?.postMessage({ kind: 'monitor-ping' }, '*')}
      allow="autoplay *; fullscreen *; picture-in-picture *"
      allowFullScreen
      className="block aspect-video w-full border-0 bg-slate-950"
    />
    <span role="status" className="block px-3 py-2 text-xs text-slate-600 dark:text-slate-300">{STATUSES[status]}</span>
  </>;
}
