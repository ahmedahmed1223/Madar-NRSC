import { useEffect, useId, useState, type ReactNode } from 'react';
import { ArabicDateInput } from '../common/ArabicDateInput';
import { basisZone, formatReadingTime } from '../../shared/dateFormat';
import { addDaysIso, localDateString } from '../../shared/dates';
import { bookingDayWindow } from '../../shared/bookingDay';
import { archiveAchievementPage, archiveAchievementPageSize, archiveAchievementQuery, type ArchiveAchievementPage } from '../../shared/archiveAchievements';

const labels = { uploaded: 'رُفعت', described: 'أُدخلت أو وُصفت لأول مرة', corrected: 'صُحّح توصيفها', uniqueMaterials: 'مواد فريدة' };
const prefix = '/api/v1/media-archive/achievements';
const dateField = 'min-w-0 w-full rounded border border-slate-300 bg-white px-2 py-2 text-sm';
const button = 'min-h-11 rounded border border-slate-300 px-3 py-2 text-sm font-semibold text-slate-800 disabled:opacity-50';
function initialDates() {
  const today = localDateString();
  return { from: addDaysIso(today, -29), to: today };
}
function windowQuery(dates: { from: string; to: string }, offset: number) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dates.from) || !/^\d{4}-\d{2}-\d{2}$/.test(dates.to)) return null;
  const from = new Date(bookingDayWindow(dates.from, basisZone()).start);
  const to = new Date(bookingDayWindow(dates.to, basisZone()).end);
  if (!Number.isFinite(+from) || !Number.isFinite(+to) || dates.from > dates.to) return null;
  return archiveAchievementQuery({ from: from.toISOString(), to: to.toISOString(), offset: String(offset) });
}
type Row = ArchiveAchievementPage['items'][number];

export function ArchiveAchievements({ capability, renderPreview }: {
  capability?: boolean;
  renderPreview?: (entry: Row, close: () => void) => ReactNode;
}) {
  const supported = capability === true;
  const id = useId();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(initialDates);
  const [dates, setDates] = useState(draft);
  const [offset, setOffset] = useState(0);
  const [revision, setRevision] = useState(0);
  const [page, setPage] = useState<ArchiveAchievementPage>();
  const [readAt, setReadAt] = useState(0);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [preview, setPreview] = useState<Row | null>(null);
  const valid = !!windowQuery(draft, 0);

  useEffect(() => {
    if (!supported || !open) return;
    const request = windowQuery(dates, offset);
    if (!request) return;
    const controller = new AbortController();
    const deadline = AbortSignal.timeout(20_000);
    setPending(true); setPage(undefined); setError(''); setPreview(null);
    fetch(prefix + '?' + request.params, { cache: 'no-store', signal: AbortSignal.any([controller.signal, deadline]),
      headers: { 'X-NRCS-Client': 'web' } })
      .then(async response => {
        if (response.status === 403) throw new Error('سجل الأرشيف غير متاح لهذا الحساب. تحقّق من الربط والصلاحيات.');
        if (response.status === 404) throw new Error('نسخة الأرشيف المتصلة لا توفر سجل الإنجاز.');
        if (!response.ok) throw new Error('تعذّر تحميل سجل الإنجاز من مَشهد. أعد المحاولة.');
        const data = archiveAchievementPage.safeParse(await response.json());
        if (!data.success) throw new Error('تعذّر قراءة نتيجة سجل الإنجاز.');
        if (!controller.signal.aborted) { setPage(data.data); setReadAt(Date.now()); }
      })
      .catch(reason => { if (!controller.signal.aborted) setError(deadline.aborted ? 'انتهت مهلة تحميل سجل الإنجاز.' : reason.message); })
      .finally(() => { if (!controller.signal.aborted) setPending(false); });
    return () => controller.abort();
  }, [dates, offset, open, revision, supported]);

  const nextOffset = offset + archiveAchievementPageSize;
  const rowKey = (row: Row) => JSON.stringify([row.materialId, row.action, row.performedAt]);
  return <section aria-labelledby={id + 'title'} className="mb-4 min-w-0 space-y-3 rounded-xl border border-slate-200 bg-white p-3 sm:p-4">
    <h2 id={id + 'title'} className="font-bold">إنجازي في الأرشيف</h2>
    {!supported ? <p className="text-sm text-slate-600">يمكنك البحث في مواد الأرشيف المتاحة لك. {capability === false
      ? 'سجل إنجاز الأرشيف غير مفعّل لهذا الحساب.'
      : 'نسخة الأرشيف المتصلة لا توفر سجل الإنجاز.'}</p> : <>
      <p className="text-sm text-slate-700">بيانات من مَشهد فقط، ولا تُضاف إلى إنجازات مدار.</p>
      <button type="button" aria-expanded={open} aria-controls={id + 'details'} className={button}
        onClick={() => { setOpen(!open); setPage(undefined); setPreview(null); }}>
        {open ? 'إخفاء سجل الإنجاز' : 'عرض سجل الإنجاز'}
      </button>
      <div id={id + 'details'} hidden={!open} className="min-w-0 space-y-3">
        {open && <>
          <form className="grid min-w-0 grid-cols-2 items-end gap-2 sm:grid-cols-[minmax(0,12rem)_minmax(0,12rem)_auto]"
            onSubmit={event => { event.preventDefault(); if (valid) { setDates(draft); setOffset(0); setRevision(value => value + 1); } }}>
            <label className="min-w-0 text-sm">من تاريخ<ArabicDateInput aria-label="من تاريخ" className={dateField}
              value={draft.from} onChange={event => setDraft({ ...draft, from: event.currentTarget.value })} required /></label>
            <label className="min-w-0 text-sm">إلى تاريخ<ArabicDateInput aria-label="إلى تاريخ" className={dateField}
              value={draft.to} onChange={event => setDraft({ ...draft, to: event.currentTarget.value })} required /></label>
            <button type="submit" className={button + ' col-span-2 sm:col-span-1 sm:justify-self-start'} disabled={!valid || pending}>تطبيق الفترة</button>
            <p className="col-span-2 text-xs text-slate-600 sm:col-span-3">تشمل الفترة كامل اليوم الأخير بحسب توقيت جهازك.</p>
          </form>
          {!valid && <p role="alert" className="text-sm text-rose-700">اختر فترة صحيحة لا تتجاوز سنة.</p>}
          {pending && <p role="status">جارٍ تحميل إنجازات الأرشيف…</p>}
          {error && <div role="alert" className="space-y-2 text-sm text-rose-700"><p>{error}</p><button type="button" className={button}
            onClick={() => setRevision(value => value + 1)}>إعادة المحاولة</button></div>}
          {page && <div className="space-y-3">
            <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {(Object.keys(labels) as (keyof typeof labels)[]).map(key => <div key={key} className="min-w-0 break-words rounded bg-slate-100 p-2">
                <dt className="text-xs font-medium text-slate-700">{labels[key]}</dt><dd className="text-lg font-bold tabular-nums">{page.counts[key]}</dd>
              </div>)}
            </dl>
            <p className="text-sm">آخر قراءة <bdi>{formatReadingTime(new Date(readAt))}</bdi> · {page.total} حركة. تُحسب المادة مرة واحدة ضمن موادك ولو شارك فيها زملاء، وتظهر عملياتك عليها منفصلة في السجل.</p>
            {page.total === 0 ? <p role="status">لا توجد إنجازات مسجّلة في هذه الفترة.</p> : <>
              <ul className="divide-y divide-slate-200 rounded border border-slate-200">
                {page.items.map(row => <li key={rowKey(row)} className="flex min-w-0 flex-wrap items-center justify-between gap-2 p-2.5">
                  <div className="min-w-0 grow basis-48 space-y-1">
                    <p dir="auto" className="wrap-anywhere font-semibold">{row.title}</p>
                    <p className="wrap-anywhere text-xs text-slate-700">{labels[row.action]} · <bdi>{formatReadingTime(row.performedAt)}</bdi>
                      {row.folder && <> · <bdi>{row.folder}</bdi></>}
                      {row.state === 'uploaded_only' && <> · رُفعت؛ لم يُؤكَّد توثيق الأرشفة</>}
                    </p>
                  </div>
                  {row.state !== 'uploaded_only' && renderPreview && <button type="button" className={button}
                    aria-expanded={preview ? rowKey(preview) === rowKey(row) : false}
                    onClick={() => setPreview(row)}>معاينة المادة</button>}
                </li>)}
              </ul>
              {preview && renderPreview?.(preview, () => setPreview(null))}
              {(offset > 0 || nextOffset < page.total) && <nav aria-label="صفحات إنجاز الأرشيف" className="flex flex-wrap gap-2">
                <button type="button" className={button} disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - archiveAchievementPageSize))}>السابقة</button>
                <button type="button" className={button} disabled={nextOffset >= page.total} onClick={() => setOffset(nextOffset)}>التالية</button>
              </nav>}
            </>}
          </div>}
        </>}
      </div>
    </>}
  </section>;
}
