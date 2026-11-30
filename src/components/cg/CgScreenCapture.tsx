import { Camera, Download, ExternalLink } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Modal } from '../common/Modal';
import { cgButton, CgError, cgPrimary, cgRow } from './CgControls';

type Capture = { url: string; name: string };

async function captureFrame(stream: MediaStream): Promise<Blob> {
  const video = document.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.srcObject = stream;
  const timeout = AbortSignal.timeout(8000);
  try {
    await Promise.race([video.play(), new Promise<never>((_, reject) => {
      timeout.addEventListener('abort', () => reject(new Error('تعذّر قراءة لقطة من الشاشة المختارة.')), { once: true });
    })]);
    if (!video.videoWidth || !video.videoHeight) throw new Error('الشاشة المختارة لا تعرض صورة الآن.');
    const canvas = document.createElement('canvas');
    const scale = Math.min(1, 3840 / Math.max(video.videoWidth, video.videoHeight));
    canvas.width = Math.max(1, Math.round(video.videoWidth * scale));
    canvas.height = Math.max(1, Math.round(video.videoHeight * scale));
    const context = canvas.getContext('2d');
    if (!context) throw new Error('تعذّر إنشاء صورة من اللقطة.');
    context.drawImage(video, 0, 0, canvas.width, canvas.height);
    return await new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('تعذّر حفظ الصورة.')), 'image/png');
    });
  } finally {
    video.srcObject = null;
  }
}

export function CgBroadcastCaptureLink({ bridgeLiveUrl, className = cgButton, stationName }: {
  bridgeLiveUrl: string; className?: string; stationName?: string;
}) {
  return <a className={className + ' inline-flex min-h-11 items-center justify-center gap-2'} href={bridgeLiveUrl}
    target="_blank" rel="noopener noreferrer" title="يفتح صفحة الالتقاط في الجسر في تبويب جديد">
    <Camera size={17} aria-hidden="true" />
    <span>التقاط صورة من البث{stationName ? ' · ' + stationName : ''}</span>
    <ExternalLink size={13} aria-hidden="true" />
  </a>;
}

export function CgScreenCapture({ bridgeLiveUrl }: { bridgeLiveUrl?: string }) {
  const [capturing, setCapturing] = useState(false);
  const [capture, setCapture] = useState<Capture>();
  const [error, setError] = useState('');
  const activeStream = useRef<MediaStream | null>(null);
  const mounted = useRef(false);
  const supported = window.isSecureContext && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      activeStream.current?.getTracks().forEach(track => track.stop());
    };
  }, []);
  useEffect(() => () => {
    if (capture) URL.revokeObjectURL(capture.url);
  }, [capture]);

  async function snapshot() {
    if (capturing) return;
    setCapturing(true);
    setError('');
    let stream: MediaStream | undefined;
    try {
      // Request permission directly from the button click and release sharing after one frame.
      stream = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: false });
      if (!mounted.current) return;
      activeStream.current = stream;
      const image = await captureFrame(stream);
      if (!mounted.current) return;
      setCapture({ url: URL.createObjectURL(image), name: 'madar-screen-' + new Date().toISOString().replace(/[:.]/g, '-') + '.png' });
    } catch (reason) {
      if (mounted.current) setError(reason instanceof DOMException && reason.name === 'NotAllowedError'
        ? 'لم تُمنح مشاركة الشاشة. أعد المحاولة واختر النافذة المراد التقاطها.'
        : reason instanceof Error ? reason.message : 'تعذّر التقاط الشاشة.');
    } finally {
      stream?.getTracks().forEach(track => track.stop());
      activeStream.current = null;
      if (mounted.current) setCapturing(false);
    }
  }

  if (!supported && !bridgeLiveUrl) return null;
  return <div className={cgRow}>
    {bridgeLiveUrl && <CgBroadcastCaptureLink bridgeLiveUrl={bridgeLiveUrl} />}
    {supported && <button type="button" className={cgButton + ' inline-flex items-center gap-2'} disabled={capturing}
      title="التقاط لقطة من نافذة أو شاشة تختارها" onClick={() => void snapshot()}>
      <Camera size={17} aria-hidden="true" /> {capturing ? 'جارٍ التقاط الشاشة…' : 'التقاط شاشة'}
    </button>}
    <CgError error={error} />
    <Modal isOpen={!!capture} title="معاينة لقطة الشاشة" subtitle="اللقطة من النافذة أو الشاشة التي اخترتها، وتُحفظ على جهازك عند التنزيل."
      onClose={() => setCapture(undefined)} maxWidth="4xl">
      {capture && <div className="space-y-3">
        <img className="mx-auto max-h-[62vh] w-auto max-w-full rounded-lg object-contain" src={capture.url} alt="لقطة الشاشة المختارة" />
        <div className={cgRow}>
          <a className={cgPrimary + ' inline-flex items-center gap-2'} href={capture.url} download={capture.name} data-autofocus>
            <Download size={17} aria-hidden="true" />تنزيل PNG
          </a>
        </div>
      </div>}
    </Modal>
  </div>;
}
