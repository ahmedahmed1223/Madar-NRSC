import { useEffect, useRef, useState } from 'react';
import { Check, Copy, FileArchive, X } from 'lucide-react';
import type { BulletinStory } from '../../shared/bulletins';
import { buildRundownBundle } from '../../services/ografRundownBundle';
import { copyTextToClipboard } from '../../services/clipboard';

function RehearsalFingerprint({ fingerprint }: { fingerprint: string }) {
  const [copied, setCopied] = useState<boolean>();
  return <details className="min-w-0 max-w-full text-xs text-slate-700 dark:text-slate-200">
    <summary className="min-h-11 cursor-pointer content-center font-bold sm:min-h-9">بصمة حزمة قائمة التشغيل</summary>
    <div className="flex max-w-sm flex-wrap items-center gap-2 py-2">
      <span>للتأكد من مطابقة الملف، انقل البصمة من هنا إلى جهاز الكنترول عبر قناة موثوقة. يبدأ التشغيل بمعاينة محلية خارج الهواء.</span>
      <code dir="ltr" className="min-w-0 select-all break-all" aria-label="SHA-256">{fingerprint}</code>
      <button type="button" className="inline-flex min-h-11 items-center gap-1 rounded-lg border px-3 font-bold sm:min-h-9"
        onClick={async event => setCopied(await copyTextToClipboard(fingerprint, event.currentTarget))}>
        {copied ? <Check size={16} aria-hidden /> : <Copy size={16} aria-hidden />}نسخ البصمة
      </button>
      <span role="status">{copied === undefined ? '' : copied ? 'نُسخت البصمة' : 'حدّد البصمة وانسخها يدويًا.'}</span>
    </div>
  </details>;
}

export function OgrafBundleExport({ stories }: { stories: BulletinStory[] }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const [receipt, setReceipt] = useState<{ key: string; fingerprint: string }>();
  const active = useRef<AbortController | null>(null);
  const key = JSON.stringify(stories.map(s => [s.id, s.killed, s.floated, s.approvedOgraf, s.approvedOgrafUsage, s.ografInstances, s.clipSeconds, s.manualSeconds]));
  useEffect(() => {
    setPending(false);
    setReceipt(undefined);
    setError('');
    return () => { active.current?.abort(); active.current = null; };
  }, [key]);
  if (!stories.some(s => !s.killed && !s.floated && (s.approvedOgraf || s.ografInstances?.some(i => !i.hidden)))) return null;
  const download = async () => {
    if (active.current) { active.current.abort(); return; }
    const request = new AbortController();
    active.current = request;
    setReceipt(undefined);
    setPending(true);
    setError('');
    try {
      const bytes = await buildRundownBundle(stories, request.signal);
      request.signal.throwIfAborted();
      // Hash the exact download, independently of any metadata inside the ZIP.
      const file = new Uint8Array(bytes);
      const digest = await crypto.subtle.digest('SHA-256', file);
      request.signal.throwIfAborted();
      const fingerprint = Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([file], { type: 'application/zip' }));
      link.download = 'madar-playlist.zip';
      link.click();
      setReceipt({ key, fingerprint });
      window.setTimeout(() => URL.revokeObjectURL(link.href), 10000);
    } catch (e) {
      if (!request.signal.aborted) setError(e instanceof Error && /^[\u0600-\u06ff]/.test(e.message)
        ? e.message : 'تعذّر إنشاء الحزمة. راجع القوالب وصلاحية التنزيل.');
    } finally {
      if (active.current === request) { active.current = null; setPending(false); }
    }
  };
  return <>
    <button type="button" onClick={download} className="flex items-center gap-1 min-h-11 sm:min-h-9 px-3 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-700 hover:bg-slate-50"
      title="تنزيل تصاميم القصص الظاهرة مع بيانات الظهور بالترتيب لمعاينة محلية خارج الهواء">
      {pending ? <X size={16}/> : <FileArchive size={16}/>}{pending ? 'إلغاء تجهيز الحزمة' : 'حزمة قائمة التشغيل'}
    </button>
    {receipt?.key === key && <RehearsalFingerprint fingerprint={receipt.fingerprint} />}
    {error && <span role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</span>}
  </>;
}
