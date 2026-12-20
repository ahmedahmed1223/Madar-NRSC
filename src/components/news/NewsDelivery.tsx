import React, { useEffect, useState } from 'react';
import type { NewsItem } from '../../types';
import { apiFetch } from '../../services/http';
import { publicationSites, placements, type NewsDeliveryOptions, type DeliveryMode, type PublicationSite } from '../../shared/newsDelivery';

type Choice = { site: PublicationSite; mode: DeliveryMode; version: number } | { mode: 'approve'; version: number };

export function NewsDelivery({ item, blocked, version }: { item: NewsItem; blocked: boolean; version?: number }) {
  const route = '/api/v1/news-delivery/' + encodeURIComponent(item.id);
  const [options, setOptions] = useState<NewsDeliveryOptions>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [reload, setReload] = useState(0);
  const [choice, setChoice] = useState<Choice>();
  const refresh = () => {
    setChoice(undefined);
    setOptions(undefined);
    setReload(n => n + 1);
  };
  useEffect(() => {
    const controller = new AbortController();
    apiFetch<NewsDeliveryOptions>(route, { signal: controller.signal, cache: 'no-store' }).then(data => {
      if (!controller.signal.aborted) setOptions(data);
    }).catch(() => {
      if (!controller.signal.aborted) setError('تعذّر تحديث حالة التوزيع. أعد التحقق قبل الإرسال.');
    });
    return () => controller.abort();
  }, [route, reload]);
  if (!options) return error ? <div role="alert" className="flex flex-wrap gap-2 items-center text-sm">
    <span>{error}</span>
    <button type="button" className="underline min-h-10" onClick={() => { setError(''); refresh(); }}>إعادة التحقق من التوزيع</button>
  </div> : null;
  if (!options.sites.length) return null;
  const stale = options.updatedAt !== item.updatedAt || version !== options.version;
  const confirm = async () => {
    if (!choice || busy || stale || blocked || choice.version !== options.version) return;
    setBusy(true);
    setError('');
    try {
      await apiFetch(route, { method: 'POST', json: choice });
    } catch { setError('تعذّر تأكيد العملية. راجع حالة النسخة المحفوظة.'); }
    finally { setBusy(false); refresh(); }
  };
  return <section className="rounded-lg border border-slate-200 dark:border-slate-700 p-3 space-y-2 text-sm" aria-label="التوزيع الرقمي">
    <div className="flex items-center justify-between gap-2">
      <h3 className="font-bold">أين يظهر هذا الخبر؟</h3>
      <button type="button" className="underline min-h-10" disabled={busy} onClick={() => { setError(''); refresh(); }}>تحديث الحالة</button>
    </div>
    {options.blockedReason && <p>{options.blockedReason}</p>}
    {options.approvalRequired && <div className="flex items-center flex-wrap gap-2">
      <p>لم تُعتمد هذه النسخة للتوزيع الخارجي بعد.</p>
      {options.canApprove && !choice && <button type="button" className="min-h-11 rounded-md border px-3 disabled:opacity-50"
        disabled={busy || stale || blocked} onClick={() => setChoice({ mode: 'approve', version: options.version })}>
        اعتماد نسخة التوزيع
      </button>}
    </div>}
    {!options.approvalRequired && !options.blockedReason && options.sites.every(site => !Object.keys(site.modes).length) &&
      <p>اعتمدت النسخة للتوزيع. يتولى الإرسال موظف بصلاحية النشر.</p>}
    {options.sites.map(({id, modes}) => (['draft','publish'] as const).map(mode => {
      const receipt = modes[mode];
      if (receipt === undefined) return null;
      const complete = receipt?.state === 'published' || receipt?.state === 'draft';
      return <div key={id + mode} className="flex items-center flex-wrap gap-2">
        <strong>{publicationSites[id]}</strong>
        {receipt && <span>{({sending: 'قيد الإرسال', uncertain: 'النتيجة غير مؤكدة', draft: 'حُفظت المسودة', published: 'نُشر'})[receipt.state]} · {receipt.attempts} محاولة</span>}
        {receipt?.positions?.map(p => <span key={p}>{placements[p]}</span>)}
        {receipt?.url && <a className="underline" target="_blank" rel="noopener noreferrer" href={receipt.url}>فتح المادة</a>}
        {!complete && receipt?.state !== 'sending' && <button type="button" className="min-h-11 rounded-md border px-3 disabled:opacity-50"
          disabled={blocked || stale || busy} onClick={() => setChoice({site:id, mode, version: options.version})}>
          {receipt ? 'إعادة محاولة ' : ''}{mode === 'draft' ? 'إرسال مسودة' : 'نشر خارجي'}
        </button>}
      </div>;
    }))}
    {(blocked || stale) && <p>احفظ آخر تعديل وافتح النسخة المعتمدة أولًا.</p>}
    {choice && <div className="space-y-2" role="group" aria-label="تأكيد التوزيع">
      {choice.mode === 'approve' ? <p>اعتماد «{item.title}» للتوزيع، نسخة {choice.version}. يتطلب الإرسال إجراءً منفصلًا.</p> : <>
        <p>{choice.mode === 'draft' ? 'إرسال مسودة' : 'نشر علني'} لدى {publicationSites[choice.site]} · {item.title} · نسخة {choice.version}</p>
        <p>يُرسل العنوان والمقدمة والنص فقط مع معرّفات المادة والمحطة وحالة العاجل.</p>
      </>}
      <button type="button" disabled={busy || blocked || stale || choice.version !== options.version}
        className="min-h-11 px-3 rounded-md bg-teal-800 text-white" onClick={() => void confirm()}>
        {busy ? 'جارٍ التأكيد…' : choice.mode === 'approve' ? 'تأكيد اعتماد النسخة' : choice.mode === 'draft' ? 'تأكيد إرسال المسودة' : 'تأكيد النشر الخارجي'}
      </button>
      <button type="button" className="min-h-11 px-3" disabled={busy} onClick={() => setChoice(undefined)}>إلغاء</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </section>;
}
