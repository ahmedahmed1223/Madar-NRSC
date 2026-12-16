import { useState } from 'react';
import { appLocale } from '../../shared/dateFormat';
import { historyCsv, historyLocalTime } from '../../shared/cgHistory';
import { stationTimeZone } from '../../shared/dates';
import { downloadCsv } from '../../services/csvExport';
import { apiService } from '../../services/api';
import { cgDecisions, cgEvidenceSources, cgHistoryCategories, type CgHistoryItem } from '../../shared/cgHistory';
import { bridgePath, cgCommand, useCgCommand, useCgQuery } from './cgApi';
import { CgError, cgButton, cgInput, cgPanel } from './CgControls';

const pageSize = 30;
const labels = { edit: 'تحرير', preview: 'معاينة', send: 'أمر بث', capture: 'التقاط' } as const;
const outcomes = {
  accepted: ['قبله الجسر', 'bg-slate-100 text-slate-800'],
  rejected: ['لم يُقبل', 'bg-rose-50 text-rose-800'],
  uncertain: ['نتيجة غير مؤكدة', 'bg-amber-50 text-amber-900'],
} as const;
const actions: Record<string, string> = {
  add: 'إضافة', update: 'تعديل', create: 'إنشاء', remove: 'إزالة', show: 'إظهار', hide: 'إخفاء', start: 'تشغيل',
  stop: 'إيقاف', 'start-selected': 'تشغيل المحدد', 'preview-selected': 'معاينة المحدد', preview: 'معاينة',
  upload: 'رفع ملف', publish: 'نشر', schedule: 'جدولة', capture: 'طلب التقاط', 'read-file': 'فتح اللقطة',
  confirm: 'تأكيد', review: 'مراجعة', pause: 'إيقاف مؤقت', resume: 'استئناف', apply: 'تطبيق', inspect: 'فحص',
  'save-image': 'حفظ صورة', rehearse: 'بروفة', 'rehearse-preview': 'مراجعة البروفة',
};
const entities: Record<string, string> = { urgent: 'العواجل', bulletins: 'الموجز', ticker: 'شريط الأخبار', output: 'خرج البث' };

function ReviewObservation({ item, refresh, captures }: { item: CgHistoryItem; refresh: () => Promise<unknown>; captures: CgHistoryItem[] }) {
  const command = useCgCommand();
  const [saved, setSaved] = useState(false);
  const review = item.reviewed;
  if (review) return <p className="sm:col-span-3 text-sm">مراجعة بشرية · {cgEvidenceSources[review.source]} · {cgDecisions[review.decision]} · <bdi>{review.by}</bdi> · <time dateTime={review.at}>{review.at}</time>
    {review.evidence && <span className="block break-all">بصمة اللقطة المفتوحة · <bdi>{review.evidence.at} SHA-256 {review.evidence.sha256}</bdi></span>}</p>;
  if (!item.canReview) return null;
  if (saved) return <p role="status">حُفظت المراجعة دون إعادة إرسال الأمر.</p>;
  return <form className="sm:col-span-3 flex flex-wrap items-center gap-2" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void command.run(async () => {
      await cgCommand(item.stationId, '/history/' + encodeURIComponent(item.id) + '/observation',
        { source: data.get('source'), decision: data.get('decision'), evidenceId: data.get('evidenceId') || undefined });
      setSaved(true);
      await refresh();
    });
  }}>
    <p className="w-full text-sm">راجع خرج المحطة في وقت الأمر. يحفظ القرار دون إعادة إرسال الأمر.</p>
    <select required name="source" aria-label="مصدر التحقق" className={cgInput} defaultValue="">
      <option disabled value="">مصدر التحقق</option>
      {Object.entries(cgEvidenceSources).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
    </select>
    <select required name="decision" aria-label="نتيجة المراجعة" className={cgInput} defaultValue="">
      <option disabled value="">نتيجة المراجعة</option>
      {Object.entries(cgDecisions).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
    </select>
    <select name="evidenceId" aria-label="لقطة التحقق" className={cgInput} defaultValue="">
      <option value="">ملاحظة بشرية دون لقطة</option>
      {captures.filter(c => c.captureDigest && c.stationId === item.stationId && c.at >= item.at).map(c =>
        <option key={c.id} value={c.id}>فُتحت في {new Date(c.at).toLocaleString(appLocale())} · {c.captureDigest?.slice(0, 12)}</option>)}
    </select>
    <button type="submit" disabled={command.busy} className={cgButton}>حفظ المراجعة</button>
    <CgError error={command.error}/>
  </form>;
}

export function CgOperationHistory({ stationId, stationName }: { stationId: string; stationName: string }) {
  const [category, setCategory] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [offset, setOffset] = useState(0);
  const invalid = !!from && !!to && from > to;
  const params = new URLSearchParams({ limit: String(pageSize), offset: String(offset) });
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) || 'UTC';
  params.set('basis', 'station');
  if (category) params.set('category', category);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  const history = useCgQuery<{ items: CgHistoryItem[]; hasMore: boolean }>(invalid ? null : bridgePath(stationId, '/history?' + params));
  const captures = useCgQuery<{ items: CgHistoryItem[] }>(history.data?.items.some(item => item.canReview)
    ? bridgePath(stationId, '/history?limit=100&category=capture') : null);
  const date = new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });

  return <section dir="rtl" className={cgPanel + ' min-w-0 space-y-4'} aria-labelledby="cg-history-title">
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="min-w-0">
        <h2 id="cg-history-title" className="text-base font-bold">سجل الجرافيك <span className="text-slate-600">· {stationName}</span></h2>
        <p className="mt-1 text-sm text-slate-600">قبول الأمر في الجسر لا يؤكد ظهوره على البث.</p>
      </div>
      <button type="button" className={cgButton} disabled={invalid} onClick={() => { void history.refresh(); if (captures.data) void captures.refresh(); }}>تحديث السجل</button>
      <button type="button" className={cgButton} disabled={invalid || !history.data?.items.length} onClick={() => {
        if (history.data) downloadCsv('cg-history-' + stationId, historyCsv(history.data.items, zone));
      }}>تصدير الصفحة بالتوقيتين</button>
    </div>
    <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 sm:grid-cols-3">
      <label className="grid min-w-0 gap-1 text-xs font-semibold">نوع الإجراء
        <select className={cgInput + ' w-full'} value={category} onChange={e => { setCategory(e.target.value); setOffset(0); }}>
          <option value="">الكل</option>
          {cgHistoryCategories.map(key => <option key={key} value={key}>{labels[key]}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold">من تاريخ
        <input type="date" className={cgInput + ' w-full min-w-0'} value={from} aria-invalid={invalid} onChange={e => { setFrom(e.target.value); setOffset(0); }} />
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold">إلى تاريخ
        <input type="date" className={cgInput + ' w-full min-w-0'} value={to} aria-invalid={invalid} onChange={e => { setTo(e.target.value); setOffset(0); }} />
      </label>
    </div>
    <p className="text-xs text-slate-600">التصفية بتوقيت المحطة <bdi>{zone}</bdi>. يظهر توقيت UTC للمطابقة.</p>
    {invalid && <p role="alert" className="text-sm text-rose-800">تاريخ البداية يجب ألا يكون بعد تاريخ النهاية.</p>}
    {!invalid && history.pending && <p role="status">جارٍ تحميل السجل…</p>}
    {history.error && <CgError error={history.error} />}
    {!history.error && history.data && (history.data.items.length === 0
      ? <p className="rounded-lg border border-slate-200 p-3 text-sm text-slate-700">لا توجد عمليات مسجّلة تطابق هذه الخيارات.</p>
      : <ul className="divide-y divide-slate-200 rounded-lg border border-slate-200">
        {history.data.items.map(item => <li key={item.id} className="grid min-w-0 gap-1 p-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-center sm:gap-3">
          <div className="min-w-0 break-words">
            <p className="text-sm font-semibold">{labels[item.category]} · {Object.hasOwn(actions, item.action) ? actions[item.action] : <bdi>{item.action}</bdi>}</p>
            <p className="text-xs text-slate-600">{entities[item.entity.split('/')[1]] ?? 'الجرافيك'}{item.targetId && <> · <bdi>{item.targetId}</bdi></>}</p>
          </div>
          <div className="min-w-0 break-words text-xs text-slate-700">
            <p><bdi>{item.actorName}</bdi></p>
            <time dateTime={item.at} className="block tabular-nums"><bdi>{historyLocalTime(item.at, zone)}</bdi> · المحطة</time>
            <time dateTime={item.at} className="tabular-nums"><bdi>{date.format(new Date(item.at))}</bdi> UTC</time>
          </div>
          <span className={'justify-self-start rounded-full px-2 py-1 text-xs font-semibold ' + outcomes[item.outcome][1]}>{outcomes[item.outcome][0]}</span>
          {item.outcome === 'uncertain' && item.category === 'send' && <ReviewObservation item={item} captures={captures.data?.items || []} refresh={history.refresh} />}
        </li>)}
      </ul>)}
    {(offset > 0 || history.data?.hasMore) && <nav aria-label="صفحات سجل الجرافيك" className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className={cgButton} disabled={!offset} onClick={() => setOffset(value => value - pageSize)}>السابق</button>
      <span className="text-xs text-slate-700">الصفحة {offset / pageSize + 1}</span>
      <button type="button" className={cgButton} disabled={!history.data?.hasMore} onClick={() => setOffset(value => value + pageSize)}>التالي</button>
    </nav>}
  </section>;
}
