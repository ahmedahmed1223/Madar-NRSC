import { useEffect, useRef, useState } from 'react';
import { Camera, Download } from 'lucide-react';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { Modal } from '../common/Modal';
import { CgError, CgIconButton, cgButton } from './CgControls';
import { captureBroadcastPhoto, CaptureExpired } from './cgBroadcastCaptureApi';

const photoAction = 'التقاط صورة من البث';
const actionStyle = ' inline-flex min-h-11 items-center justify-center gap-2';
const sourceLabels: Record<string, string> = { primary: 'المصدر الرئيسي', backup: 'المصدر الاحتياطي' };

interface BroadcastCaptureProps {
  stationId: string;
  stationName?: string;
  canCapture?: boolean;
  iconOnly?: boolean;
  className?: string;
}

export function CgBroadcastCapture({ stationId, stationName, canCapture, iconOnly, className }: BroadcastCaptureProps) {
  if (!canCapture) return null;
  return <BroadcastCaptureButton key={stationId} stationId={stationId} stationName={stationName} className={className} iconOnly={iconOnly} />;
}

type CapturePhoto = Awaited<ReturnType<typeof captureBroadcastPhoto>>['capture'];
type CaptureResult = { photo: CapturePhoto; url: string } | { expired: true } | { error: string };

function BroadcastCaptureButton({ stationId, stationName, iconOnly, className = cgButton }: Pick<BroadcastCaptureProps, 'stationId' | 'stationName' | 'iconOnly' | 'className'>) {
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<CaptureResult>();
  const request = useRef<AbortController | null>(null);
  const previewUrl = useRef<string | null>(null);
  const preview = result && 'photo' in result ? result : undefined;

  function releasePreview() {
    if (previewUrl.current) URL.revokeObjectURL(previewUrl.current);
    previewUrl.current = null;
  }

  useEffect(() => () => {
    request.current?.abort();
    request.current = null;
    releasePreview();
  }, []);

  useEffect(() => {
    if (!preview) return;
    const timer = window.setTimeout(() => {
      releasePreview();
      setResult({ expired: true });
    }, Math.max(0, preview.photo.expiresAt - Date.now()));
    return () => window.clearTimeout(timer);
  }, [preview]);

  const takePhoto = async () => {
    if (request.current) return;
    const controller = new AbortController();
    request.current = controller;
    releasePreview();
    setResult(undefined);
    setBusy(true);
    const timeout = window.setTimeout(() => controller.abort(new Error('تعذّر التحقق من نتيجة الالتقاط ضمن المهلة.')), 45_000);
    try {
      const { capture, jpeg } = await captureBroadcastPhoto(stationId, controller.signal);
      if (request.current !== controller) return;
      previewUrl.current = URL.createObjectURL(jpeg);
      setResult({ photo: capture, url: previewUrl.current });
    } catch (error) {
      if (request.current !== controller) return;
      if (error instanceof CaptureExpired) setResult({ expired: true });
      else {
        const failure = controller.signal.aborted ? controller.signal.reason : error;
        setResult({ error: failure instanceof Error && !(failure instanceof TypeError)
          ? failure.message : 'تعذّر الاتصال بالخادم لالتقاط صورة البث.' });
      }
    } finally {
      window.clearTimeout(timeout);
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  };

  const capturedAt = preview?.photo.completedAt ? new Date(preview.photo.completedAt) : null;

  const label = photoAction + (stationName ? ' · ' + stationName : '');
  return <div className="flex flex-wrap items-center gap-2">
    {iconOnly
      ? <CgIconButton icon={Camera} label={label} tooltip={photoAction} aria-busy={busy} disabled={busy} onClick={() => void takePhoto()} />
      : <button type="button" className={className + actionStyle + ' disabled:opacity-50'} title={photoAction}
      aria-busy={busy} aria-label={label}
      disabled={busy} onClick={() => void takePhoto()}>
      <Camera size={17} aria-hidden="true" />
      <span className="sm:hidden">لقطة من البث</span>
      <span className="hidden sm:inline">{photoAction}{stationName ? ' · ' + stationName : ''}</span>
    </button>}
    {busy && <span role="status" className="text-sm">جارٍ التقاط الصورة…</span>}
    <Modal isOpen={Boolean(result)} title="صورة من خرج البث" subtitle={stationName} maxWidth="lg"
      onClose={() => { releasePreview(); setResult(undefined); }}>
      {preview && <div className="space-y-3">
        <img src={preview.url} alt="صورة ملتقطة من خرج البث" className="max-h-[55dvh] w-full rounded-lg bg-slate-950 object-contain" />
        <div className="flex flex-wrap items-center justify-between gap-2 text-sm text-slate-700">
          <div className="flex flex-wrap items-center gap-2">
            <span>{sourceLabels[preview.photo.source] ?? 'مصدر غير محدّد'}</span>
            {capturedAt && <time dateTime={capturedAt.toISOString()}>{capturedAt.toLocaleString(appLocale(), {
              ...zoneOptions(), dateStyle: 'short', timeStyle: 'medium',
            })}</time>}
          </div>
          <a className={cgButton + actionStyle} href={preview.url} download="broadcast-output.jpg">
            <Download size={16} aria-hidden="true" /> تنزيل الصورة
          </a>
        </div>
      </div>}
      {result && 'expired' in result && <div className="space-y-3">
        <p role="status" className="text-sm">انتهت صلاحية الصورة أو لم تعد متاحة. يمكنك التقاط صورة جديدة.</p>
        <button type="button" className={cgButton} onClick={() => void takePhoto()}>التقاط صورة جديدة</button>
      </div>}
      {result && 'error' in result && <div className="space-y-3">
        <CgError error={result.error} />
        <button type="button" className={cgButton} onClick={() => void takePhoto()}>إعادة المحاولة</button>
      </div>}
    </Modal>
  </div>;
}
