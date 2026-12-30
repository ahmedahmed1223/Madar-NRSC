import { useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { ArabicDateInput } from '../common/ArabicDateInput';
import { appLocale } from '../../shared/dateFormat';
import { historyCsv, historyLocalTime } from '../../shared/cgHistory';
import { fromLocalInputValue, stationTimeZone } from '../../shared/dates';
import { downloadCsv } from '../../services/csvExport';
import { apiService } from '../../services/api';
import { apiFetch } from '../../services/http';
import { cgDecisions, cgDisplayCandidate, cgEvidenceSources, cgHistoryCategories, type CgHistoryItem } from '../../shared/cgHistory';
import { bridgePath, cgCommand, useCgCommand, useCgQuery } from './cgApi';
import { CgError, cgButton, cgInput, cgPanel } from './CgControls';

const pageSize = 30;
const historyButton = cgButton + ' inline-flex items-center justify-center gap-1.5';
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
  const [source, setSource] = useState('');
  const [decision, setDecision] = useState('');
  const [matched, setMatched] = useState(false);
  const zone = stationTimeZone(apiService.getSettings().defaultTimezone) || 'UTC';
  const eligible = cgDisplayCandidate(item, item.targetId) && decision === 'observed' && ['main', 'recording'].includes(source);
  const review = item.reviewed;
  if (review) return <p className="sm:col-span-3 text-sm">مراجعة بشرية · {cgEvidenceSources[review.source]} · {cgDecisions[review.decision]} · <bdi>{review.by}</bdi> · <time dateTime={review.at}>{review.at}</time>
    {review.display && <span className="block">تأكّد ظهور المادة على الطبقة {review.display.layer} · <bdi>{historyLocalTime(review.display.shownAt, zone)}</bdi>
      {review.display.hiddenAt && <> حتى <bdi>{historyLocalTime(review.display.hiddenAt, zone)}</bdi></>}</span>}
    {review.evidence && <span className="block break-all">بصمة اللقطة المفتوحة · <bdi>{review.evidence.at} SHA-256 {review.evidence.sha256}</bdi></span>}</p>;
  if (!item.canReview) return null;
  if (saved) return <p role="status">حُفظت المراجعة دون إعادة إرسال الأمر.</p>;
  return <details className="sm:col-span-3" open={item.outcome === 'uncertain' || undefined}>
    <summary className="cursor-pointer py-2 text-sm font-bold">مراجعة الأثر على الخرج</summary>
    <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const instant = (key: string) => {
      const value = String(data.get(key) || '');
      if (!value) return undefined;
      const minute = fromLocalInputValue(value.slice(0, 16), zone);
      return minute && new Date(Date.parse(minute) + Number(value.slice(17, 19) || '0') * 1000).toISOString();
    };
    void command.run(async () => {
      await cgCommand(item.stationId, '/history/' + encodeURIComponent(item.id) + '/observation',
        { source, decision, evidenceId: data.get('evidenceId') || undefined,
          ...(eligible && matched && { display: { layer: Number(data.get('layer')), shownAt: instant('shownAt'), hiddenAt: instant('hiddenAt') } }) });
      setSaved(true);
      await refresh();
    });
  }}>
    <p className="w-full text-sm">راجع خرج المحطة في وقت الأمر. يحفظ القرار دون إعادة إرسال الأمر.</p>
    <select required name="source" aria-label="مصدر التحقق" className={cgInput} value={source} onChange={e => { setSource(e.target.value); setMatched(false); }}>
      <option disabled value="">مصدر التحقق</option>
      {Object.entries(cgEvidenceSources).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
    </select>
    <select required name="decision" aria-label="نتيجة المراجعة" className={cgInput} value={decision} onChange={e => { setDecision(e.target.value); setMatched(false); }}>
      <option disabled value="">نتيجة المراجعة</option>
      {Object.entries(cgDecisions).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
    </select>
    <select name="evidenceId" aria-label="لقطة التحقق" className={cgInput} defaultValue="">
      <option value="">ملاحظة بشرية دون لقطة</option>
      {captures.filter(c => c.captureDigest && c.stationId === item.stationId && c.at >= item.at).map(c =>
        <option key={c.id} value={c.id}>فُتحت في {new Date(c.at).toLocaleString(appLocale())} · {c.captureDigest?.slice(0, 12)}</option>)}
    </select>
    {eligible && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={matched} onChange={e => setMatched(e.target.checked)} />
      تحقّقت من ظهور المادة نفسها على الخرج الرئيسي</label>}
    {eligible && matched && <fieldset className="grid w-full min-w-0 gap-2 text-xs sm:grid-cols-3">
      <legend>توقيت المحطة · <bdi>{zone}</bdi> · اترك الإخفاء فارغًا إذا لم تشاهده على الطبقة نفسها.</legend>
      <label>الطبقة<input className={cgInput} type="number" min={0} max={2147483647} required name="layer" /></label>
      <label>بدء العرض<input className={cgInput} type="datetime-local" required step={1} name="shownAt" /></label>
      <label>الإخفاء<input className={cgInput} type="datetime-local" step={1} name="hiddenAt" /></label>
    </fieldset>}
    <button type="submit" disabled={command.busy} className={cgButton}>حفظ المراجعة</button>
    <CgError error={command.error}/>
  </form></details>;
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
  const history = useCgQuery<{ items: CgHistoryItem[]; hasMore: boolean; canExport?: boolean }>(invalid ? null : bridgePath(stationId, '/history?' + params));
  const output = useCgCommand();
  const captures = useCgQuery<{ items: CgHistoryItem[] }>(history.data?.items.some(item => item.canReview)
    ? bridgePath(stationId, '/history?limit=100&category=capture') : null);
  const date = new Intl.DateTimeFormat(appLocale(), { day: 'numeric', month: 'short', year: 'numeric',
    hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'UTC' });

  return <section dir="rtl" className={cgPanel + ' min-w-0 space-y-4'} aria-labelledby="cg-history-title">
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 me-auto">
        <h2 id="cg-history-title" className="text-base font-bold">سجل الجرافيك <span className="text-slate-600">· {stationName}</span></h2>
        <p className="mt-1 text-sm text-slate-600">قبول الأمر في الجسر لا يؤكد ظهوره على البث.</p>
      </div>
      <button type="button" aria-label="تحديث السجل" title="تحديث السجل" className={historyButton + ' min-w-11'} disabled={invalid || history.pending}
        onClick={() => { void history.refresh(); if (captures.data) void captures.refresh(); }}>
        <RefreshCw size={16} aria-hidden /><span className="hidden sm:inline">تحديث السجل</span>
      </button>
      {history.data?.canExport && <button type="button" className={historyButton} aria-label="تصدير الصفحة بالتوقيتين" title="تصدير الصفحة بالتوقيتين"
        disabled={invalid || output.busy || !!history.error || !history.data.items.length} onClick={() => void output.run(async () => {
          const fresh = await apiFetch<{ items: CgHistoryItem[]; canExport: boolean }>(
            bridgePath(stationId, '/history?' + params + '&output=csv'), { cache: 'no-store' });
          if (!fresh.canExport || JSON.stringify(fresh.items) !== JSON.stringify(history.data?.items)) {
            throw Error('تغيّر السجل أو نطاق التصدير. حدّث الصفحة قبل تصديرها.');
          }
          downloadCsv('cg-history-' + stationId, historyCsv(fresh.items, zone));
        })}><Download size={16} aria-hidden />تصدير الصفحة<span className="hidden sm:inline">بالتوقيتين</span></button>}
    </div>
    {output.error && <CgError error={output.error} />}
    <div className="grid gap-2 rounded-lg border border-slate-200 bg-slate-50 p-2 sm:grid-cols-3">
      <label className="grid min-w-0 gap-1 text-xs font-semibold">نوع الإجراء
        <select className={cgInput + ' w-full'} value={category} onChange={e => { setCategory(e.target.value); setOffset(0); }}>
          <option value="">الكل</option>
          {cgHistoryCategories.map(key => <option key={key} value={key}>{labels[key]}</option>)}
        </select>
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold">من تاريخ
        <ArabicDateInput className={cgInput} value={from} aria-invalid={invalid} onChange={e => { setFrom(e.target.value); setOffset(0); }} />
      </label>
      <label className="grid min-w-0 gap-1 text-xs font-semibold">إلى تاريخ
        <ArabicDateInput className={cgInput} value={to} aria-invalid={invalid} onChange={e => { setTo(e.target.value); setOffset(0); }} />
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
          <div className="min-w-0 break-words text-xs leading-5">
            <p className="text-sm font-semibold">{labels[item.category]} · {Object.hasOwn(actions, item.action) ? actions[item.action] : <bdi>{item.action}</bdi>}</p>
            <p>وجهة البث · <bdi className="font-bold">{stationName}</bdi></p>
            <p className="text-xs text-slate-600">{entities[item.entity.split('/')[1]] ?? 'الجرافيك'}{item.targetId && <> · <bdi>{item.targetId}</bdi></>}</p>
          </div>
          <div className="min-w-0 break-words text-xs leading-5 text-slate-700">
            <p className="font-bold"><bdi>{item.actorName}</bdi></p>
            <p>التبعية وقت الأمر · <bdi>{[item.actorStationName, item.actorDepartmentName].filter(Boolean).join(' · ') || 'غير متاحة'}</bdi></p>
          </div>
          <div className="grid min-w-0 gap-0.5 text-xs tabular-nums text-slate-600">
            <span className={'justify-self-start rounded-full px-2 py-1 font-semibold ' + outcomes[item.outcome][1]}>{outcomes[item.outcome][0]}</span>
            <time dateTime={item.at}><bdi>{historyLocalTime(item.at, zone)}</bdi> · المحطة</time>
            <time dateTime={item.at}><bdi>{date.format(new Date(item.at))}</bdi> UTC</time>
          </div>
          {(item.canReview || item.reviewed) && <ReviewObservation item={item} captures={captures.data?.items || []} refresh={history.refresh} />}
        </li>)}
      </ul>)}
    {(offset > 0 || history.data?.hasMore) && <nav aria-label="صفحات سجل الجرافيك" className="flex flex-wrap items-center justify-between gap-2">
      <button type="button" className={cgButton} disabled={!offset} onClick={() => setOffset(value => value - pageSize)}>السابق</button>
      <span className="text-xs text-slate-700">الصفحة {offset / pageSize + 1}</span>
      <button type="button" className={cgButton} disabled={!history.data?.hasMore} onClick={() => setOffset(value => value + pageSize)}>التالي</button>
    </nav>}
  </section>;
}
