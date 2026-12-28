import { Copy } from 'lucide-react';
import { useState } from 'react';
import { copyTextToClipboard } from '../../services/clipboard';

export function RequestGraphicText({ text, revision, updated, acknowledged }: {
  text: string;
  revision: number;
  updated: boolean;
  acknowledged: boolean;
}) {
  const [copied, setCopied] = useState<boolean | null>(null);
  return <section aria-label="نص الجرافيك" className="min-w-0 space-y-1 rounded-lg border border-slate-200 p-3">
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <h3 className="font-bold text-slate-900">نص الجرافيك · النسخة {revision}</h3>
      {updated && <span role="status" className="rounded-md bg-amber-50 px-2 py-1 font-bold text-amber-900">تغيّر النص بعد الاستلام</span>}
      {acknowledged && <span className="font-semibold text-emerald-800">تأكّد استلام النسخة الحالية</span>}
      <button type="button" disabled={!text} onClick={async event => setCopied(await copyTextToClipboard(text, event.currentTarget))}
        className="ms-auto inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-slate-200 px-3 font-bold text-blue-700 hover:bg-slate-50 sm:min-h-9">
        <Copy className="size-4" aria-hidden />نسخ نص الجرافيك
      </button>
    </div>
    <p dir="auto" className="whitespace-pre-wrap text-start text-base leading-7 text-slate-900 [overflow-wrap:anywhere] [unicode-bidi:plaintext]">{text}</p>
    {copied !== null && <p role="status" className={copied ? 'text-xs text-emerald-800' : 'text-xs text-rose-800'}>
      {copied ? 'نُسخ نص الجرافيك.' : 'تعذّر النسخ. حدّد النص وانسخه يدويًا.'}
    </p>}
  </section>;
}
