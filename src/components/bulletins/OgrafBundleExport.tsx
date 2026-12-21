import { useEffect, useRef, useState } from 'react';
import { FileArchive, X } from 'lucide-react';
import type { BulletinStory } from '../../shared/bulletins';
import { buildRundownBundle } from '../../services/ografRundownBundle';

export function OgrafBundleExport({ stories }: { stories: BulletinStory[] }) {
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  const key = JSON.stringify(stories.map(s => [s.id, s.approvedOgraf, s.approvedOgrafUsage, s.ografInstances, s.clipSeconds, s.manualSeconds]));
  useEffect(() => {
    setPending(false);
    setError('');
    return () => { active.current?.abort(); active.current = null; };
  }, [key]);
  if (!stories.some(s => s.approvedOgraf || s.ografInstances?.some(i => !i.hidden))) return null;
  const download = async () => {
    if (active.current) { active.current.abort(); return; }
    const request = new AbortController();
    active.current = request;
    setPending(true);
    setError('');
    try {
      const bytes = await buildRundownBundle(stories, request.signal);
      request.signal.throwIfAborted();
      const link = document.createElement('a');
      link.href = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/zip' }));
      link.download = 'madar-rehearsal.zip';
      link.click();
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
      title="تنزيل تصاميم القصص الظاهرة مع بيانات الظهور بالترتيب، للبروفة فقط">
      {pending ? <X size={16}/> : <FileArchive size={16}/>}{pending ? 'إلغاء تجهيز الحزمة' : 'حزمة البروفة'}
    </button>
    {error && <span role="alert" className="text-xs text-red-700 dark:text-red-300">{error}</span>}
  </>;
}
