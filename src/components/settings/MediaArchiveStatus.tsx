import { useState } from 'react';
import { Archive, RefreshCcw } from 'lucide-react';
import { apiFetch } from '../../services/http';

const messages = {
  ready: 'نجح الاتصال. MediaDB يمنح حسابك الوصول إلى الأرشيف.',
  missing: 'أكمل عنوان MediaDB الداخلي ومفتاح التوقيع في إعدادات الخادم.',
  invalid: 'تعذّر التحقق من إعداد الاتصال أو مفتاح التوقيع في الخادمين.',
  denied: 'يستجيب MediaDB. اربط حسابك في مدار بحساب مخوّل ومصادر محددة في MediaDB.',
  unavailable: 'تعذّر الوصول إلى MediaDB. تحقق من الخدمة والشبكة الداخلية ثم أعد الفحص.',
};
type Status = keyof typeof messages;

export function MediaArchiveStatus() {
  const [status, setStatus] = useState<Status>();
  const [pending, setPending] = useState(false);
  return <details className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
    <summary className="min-h-11 cursor-pointer list-none rounded-lg px-1 py-2 font-bold focus-visible:outline-2 focus-visible:outline-blue-600">
      <span className="inline-flex items-center gap-2"><Archive size={18} className="text-blue-700" aria-hidden="true" />ربط أرشيف MediaDB</span>
    </summary>
    <p className="text-sm text-slate-700">يُضبط عنوان الربط ومفتاح التوقيع على الخادم. تُدار الحسابات ومجلداتها المسموح بها في MediaDB.</p>
    <button type="button" disabled={pending} onClick={async () => {
      setPending(true); setStatus(undefined);
      try { setStatus((await apiFetch<{ state: Status }>('/api/v1/media-archive/status')).state); }
      catch { setStatus('unavailable'); }
      finally { setPending(false); }
    }} className="mt-3 inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60">
      <RefreshCcw size={16} aria-hidden="true" />{pending ? 'جارٍ فحص الأرشيف…' : 'فحص ربط الأرشيف'}
    </button>
    {status && <p role="status" className={'mt-2 rounded-lg p-2 text-sm ' + (status === 'ready' ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900')}>{messages[status]}</p>}
  </details>;
}
