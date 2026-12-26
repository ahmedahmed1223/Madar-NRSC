import { useState } from 'react';
import { Eye, RotateCw } from 'lucide-react';

/** Remount for each selection. Do not contact third-party hosts while typing a URL. */
export function UploadPreview({ kind, url, transferred }: {
  kind: 'IMAGE' | 'VIDEO' | 'AUDIO';
  url: string;
  transferred: boolean;
}) {
  const local = transferred && /^\/api\/v1\/media\/files\/[A-Za-z0-9_-]+$/.test(url);
  const [requested, request] = useState(local);
  const [failed, setFailed] = useState(false);
  const noun = kind === 'IMAGE' ? 'الصورة' : kind === 'VIDEO' ? 'الفيديو' : 'الصوت';
  const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 hover:bg-slate-50';

  if (!local && !/^https?:\/\//i.test(url)) return null;
  if (!requested) return (
    <button className={button + ' mt-2'} type="button" onClick={() => request(true)}>
      <Eye size={16} aria-hidden="true" /> معاينة {noun} من الرابط
    </button>
  );
  if (failed) return (
    <div role="status" className="mt-2 flex flex-wrap items-center gap-2 rounded-lg bg-slate-100 p-2 text-xs text-slate-800">
      <p className="min-w-0 flex-1 basis-48 leading-5">تعذّرت معاينة {noun}. {transferred
        ? 'تحقّق من صيغة الملف أو جرّب متصفحًا آخر. يمكنك متابعة الحفظ.'
        : 'تأكد من أن الرابط مباشر ومتاح للعرض.'}</p>
      <button type="button" className={button} onClick={() => setFailed(false)}>
        <RotateCw size={15} aria-hidden="true" /> إعادة المعاينة
      </button>
    </div>
  );

  const fail = () => setFailed(true);
  const label = 'معاينة ' + noun + ' قبل الحفظ';
  const visual = 'theme-fixed mt-2 w-full max-h-64 rounded-lg bg-slate-950 object-contain';
  if (kind === 'IMAGE') return <img src={url} alt={label} referrerPolicy="no-referrer" className={visual} onError={fail} />;
  const props = { src: url, controls: true, preload: 'metadata', onError: fail, 'aria-label': label } as const;
  if (kind === 'AUDIO') return <audio {...props} className="mt-2 block w-full min-w-0" />;
  return <video {...props} playsInline className={visual} />;
}
