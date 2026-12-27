import { GregorianDateField } from '../common/GregorianDateReadback';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AI_USAGE_CLASSIFICATION_LABELS, AI_USAGE_CSV_ENDPOINT, AI_USAGE_MAX_DAYS, AI_USAGE_PDF_CHECK_ENDPOINT,
  AI_USAGE_PROVIDER_LABELS, AI_USAGE_REPORT_ENDPOINT, UTC_DAY_MS, aiUsageCsvFilename, aiUsageWindow,
  type AiAdminUsageReport as UsageReport, type AiAttemptClassification,
} from '../../shared/aiAdminUsageReport';
import { AiUsageSchedule } from './AiUsageSchedule';
import { aiUsageDocument } from '../../services/documents/aiUsageDocument';
import { exportDocument } from '../../services/documents/exportDoc';
import { ApiError, apiFetch, downloadReportFile } from '../../services/http';

const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900 focus-visible:outline-2 focus-visible:outline-blue-600';
const cell = 'border-b border-slate-200 px-2 py-2 text-start align-top';
const title = 'استخدام المساعد';
const count = new Intl.NumberFormat('ar');
const isoDay = (time: number) => new Date(time).toISOString().slice(0, 10);
function Amount({ value }: { value: string | null }) {
  return value === null ? <span className="text-slate-600">غير متاح</span>
    : <bdi dir="ltr" className="break-all font-mono text-xs tabular-nums">{value}</bdi>;
}

function UsageResults({ report }: { report: UsageReport }) {
  const { scope, totals, reservations, providers } = report;
  const { attempts, requests, outcomes, tokens, cost, classifications } = totals;
  const metrics = [
    ['الطلبات', requests], ['المحاولات', attempts], ['الحجوزات غير المسوّاة', reservations],
    ['ناجحة', outcomes.success], ['فاشلة', outcomes.failure], ['نتيجة غير معلومة', outcomes.unknown],
  ] as const;
  const tokenMetrics = [['الإدخال', tokens.input], ['الإخراج', tokens.output], ['الإجمالي المبلّغ عنه', tokens.total]] as const;
  return <div className="space-y-4 border-t border-slate-200 pt-4">
    <p className="text-sm font-semibold text-slate-900">{scope.stationName} · {scope.departmentName}</p>
    {totals.points !== undefined && <p className="text-sm">النقاط الموزونة للمحاولات المسجّلة · <b>{count.format(totals.points)}</b></p>}
    {report.services?.length ? <details>
      <summary className="cursor-pointer py-3 font-semibold">تكلفة الطلب الناجح والحجوزات حسب الخدمة</summary>
      <p className="text-xs">متوسط التكلفة الفعلية بالدولار يشمل إعادات الطلب الناجح داخل الفترة. يختفي عند نقص بيانات الفوترة.</p>
      {report.services.map(service => <div key={service.group} className="border-b py-2 text-sm">
        <strong>{service.group}</strong> · {service.successes} ناجح · {service.retries} إعادة · متوسط الدولار <Amount value={service.averageUsd} />
        <p>{service.pending} معلّق {service.oldest !== undefined && <>· أقدم حجز منذ {Math.max(0, Math.floor((Date.now() - service.oldest) / 60000))} دقيقة عند العرض</>}</p>
      </div>)}
    </details> : null}
    {attempts === 0 ? <p role="status" className="text-sm text-slate-600">لا توجد محاولات مسجّلة في هذه الفترة.</p> : <>
      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-sm sm:grid-cols-3">
        {metrics.map(([label, value]) => <div key={label}>
          <dt className="text-slate-700">{label}</dt>
          <dd className="text-base font-semibold tabular-nums text-slate-900">{count.format(value)}</dd>
        </div>)}
      </dl>
      <div>
        <h3 className="text-sm font-bold text-slate-900">التكلفة المسجّلة</h3>
        <p className="mt-1 text-xs text-slate-600">محاولات بتكلفة غير معلومة <span className="font-semibold">{count.format(cost.unknown)}</span></p>
        {cost.byCurrency.length > 0 && <table className="mt-2 w-full table-fixed text-sm">
          <caption className="sr-only">مبالغ التكلفة حسب العملة</caption>
          <colgroup><col className="w-1/5" /><col className="w-2/5" /><col className="w-2/5" /></colgroup>
          <thead><tr className="text-slate-700">
            <th scope="col" className={cell}>العملة</th>
            <th scope="col" className={cell}>فعلية</th>
            <th scope="col" className={cell}>تقديرية</th>
          </tr></thead>
          <tbody>{cost.byCurrency.map(row => <tr key={row.currency}>
            <th scope="row" className={cell}><bdi dir="ltr">{row.currency}</bdi></th>
            <td className={cell}><Amount value={row.actual.amount} /></td>
            <td className={cell}><Amount value={row.estimated.amount} /></td>
          </tr>)}</tbody>
        </table>}
      </div>
      <details className="border-t border-slate-200 pt-1">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600">تصنيف نتائج المحاولات</summary>
        <p className="pb-2 text-xs text-slate-600">المحاولات المصنّفة {count.format(classifications?.classified ?? 0)} من {count.format(attempts)}.</p>
        <dl className="max-w-lg divide-y divide-slate-200 text-sm">
          {classifications && Object.entries(AI_USAGE_CLASSIFICATION_LABELS).map(([id, label]) => <div key={id} className="flex justify-between gap-4 px-2 py-2">
            <dt>{label}</dt>
            <dd className="font-semibold tabular-nums">{count.format(classifications.counts[id as AiAttemptClassification])}</dd>
          </div>)}
          <div className="flex justify-between gap-4 px-2 py-2">
            <dt>محاولات غير مصنّفة</dt>
            <dd className="font-semibold tabular-nums">{count.format(classifications?.unclassified ?? attempts)}</dd>
          </div>
        </dl>
      </details>
      <details className="border-t border-slate-200 pt-1">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600">أزمنة الاستجابة المقاسة</summary>
        {totals.latency?.measured ? <>
          <p className="text-xs text-slate-600">يُحسب الوسيط والمئين ٩٥ من أزمنة الردود المقاسة بالمللي ثانية.</p>
          <table className="mt-2 w-full table-fixed text-xs sm:text-sm">
            <caption className="sr-only">زمن الاستجابة وعدد العينات حسب المزوّد</caption>
            <thead><tr className="text-slate-700">
              <th scope="col" className={cell}>المزوّد</th>
              <th scope="col" className={cell}>المقاسة من الكل</th>
              <th scope="col" className={cell}>الوسيط</th>
              <th scope="col" className={cell}>المئين ٩٥</th>
            </tr></thead>
            <tbody>{[{ name: 'الإجمالي', latency: totals.latency }, ...providers.map(row => ({
              name: AI_USAGE_PROVIDER_LABELS[row.provider] ?? 'مزوّد آخر', latency: row.totals.latency,
            }))].map(({ name, latency }) => <tr key={name}>
              <th scope="row" className={cell}><bdi className="break-words">{name}</bdi></th>
              <td className={cell}>{latency ? count.format(latency.measured) + ' من ' +
                count.format(latency.measured + latency.unmeasured) : 'غير متاح'}</td>
              <td className={cell}>{latency?.p50Ms == null ? 'غير متاح' : count.format(latency.p50Ms)}</td>
              <td className={cell}>{latency?.p95Ms == null ? 'غير متاح' : count.format(latency.p95Ms)}</td>
            </tr>)}</tbody>
          </table>
        </> : <p className="pb-2 text-sm text-slate-600">بيانات غير كافية لعرض زمن الاستجابة.</p>}
      </details>
      <details className="border-t border-slate-200 pt-1">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600">الرموز حسب نوع الاستخدام</summary>
        <table className="w-full text-sm">
          <caption className="sr-only">الرموز الواردة في سجل المحاولات</caption>
          <thead><tr className="text-slate-700">
            <th scope="col" className={cell}>الاستخدام</th>
            <th scope="col" className={cell}>القيمة المسجّلة</th>
            <th scope="col" className={cell}>محاولات بلا قيمة</th>
          </tr></thead>
          <tbody>{tokenMetrics.map(([label, value]) => <tr key={label}>
            <th scope="row" className={cell}>{label}</th>
            <td className={cell}><Amount value={value.sum} /></td>
            <td className={cell}>{count.format(value.unknown)}</td>
          </tr>)}</tbody>
        </table>
      </details>
      <details className="border-t border-slate-200 pt-1">
        <summary className="min-h-11 cursor-pointer rounded-lg py-3 text-sm font-semibold text-blue-700 focus-visible:outline-2 focus-visible:outline-blue-600">المحاولات حسب المزوّد</summary>
        <table className="w-full text-sm">
          <caption className="sr-only">نتائج المحاولات المسجّلة حسب المزوّد</caption>
          <thead><tr className="text-slate-700">
            <th scope="col" className={cell}>المزوّد</th>
            <th scope="col" className={cell}>المحاولات</th>
            <th scope="col" className={cell}>ناجحة</th>
            <th scope="col" className={cell}>فاشلة</th>
          </tr></thead>
          <tbody>{providers.map(({ provider, totals: result }) => <tr key={provider}>
            <th scope="row" className={cell}><bdi>{AI_USAGE_PROVIDER_LABELS[provider] ?? 'مزوّد آخر'}</bdi></th>
            <td className={cell}>{count.format(result.attempts)}</td>
            <td className={cell}>{count.format(result.outcomes.success)}</td>
            <td className={cell}>{count.format(result.outcomes.failure)}</td>
          </tr>)}</tbody>
        </table>
      </details>
    </>}
  </div>;
}

type ReportState =
  | { kind: 'idle' | 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'loaded'; report: UsageReport; exportFingerprint?: string };

export function AiAdminUsageReport() {
  const [from, setFrom] = useState(() => isoDay(Date.now() - 6 * UTC_DAY_MS));
  const [until, setUntil] = useState(() => isoDay(Date.now() + UTC_DAY_MS));
  const [state, setState] = useState<ReportState>({ kind: 'idle' });
  const [exporting, setExporting] = useState(false);
  const [exportError, setExportError] = useState('');
  const pending = useRef<AbortController | null>(null);
  const exportPending = useRef<AbortController | null>(null);
  const printScope = useRef<AbortController | null>(null);
  useEffect(() => () => {
    pending.current?.abort();
    exportPending.current?.abort();
    printScope.current?.abort();
  }, []);

  function cancelExport() {
    exportPending.current?.abort();
    exportPending.current = null;
    printScope.current?.abort();
    printScope.current = null;
    setExporting(false);
    setExportError('');
  }

  async function exportReport(format: 'csv' | 'pdf', { report, exportFingerprint }: Extract<ReportState, { kind: 'loaded' }>) {
    if (exportPending.current || !exportFingerprint) return;
    printScope.current?.abort();
    printScope.current = null;
    const controller = new AbortController();
    exportPending.current = controller;
    const payload = { from: report.from, until: report.until, fingerprint: exportFingerprint };
    setExportError('');
    setExporting(true);

    const showFailure = (error: unknown) => {
      if (error instanceof ApiError && (error.status === 403 || error.code === 'AI_USAGE_REPORT_CHANGED')) {
        setState({ kind: 'loaded', report });
        setExportError(error.status === 403
          ? 'تصدير تقرير الاستخدام غير متاح ضمن صلاحيات حسابك.'
          : 'تغيّر التقرير. حدّث العرض قبل التصدير.');
      } else setExportError('تعذّر تجهيز الملف. جرّب تصدير التقرير مرة أخرى.');
    };

    const authorizePrint = async (signal: AbortSignal) => {
      if (controller.signal.aborted || signal.aborted) return false;
      try {
        await apiFetch(AI_USAGE_PDF_CHECK_ENDPOINT, { method: 'POST', json: payload, cache: 'no-store', signal });
        return !controller.signal.aborted && !signal.aborted;
      } catch (error) {
        if (!controller.signal.aborted && !signal.aborted) showFailure(error);
        return false;
      }
    };

    try {
      if (format === 'csv') {
        await downloadReportFile(AI_USAGE_CSV_ENDPOINT, payload, aiUsageCsvFilename(report), controller.signal);
      } else if (await authorizePrint(controller.signal)) {
        printScope.current = controller;
        await exportDocument(aiUsageDocument(report), 'pdf', authorizePrint);
      }
    } catch (error) {
      if (!controller.signal.aborted) showFailure(error);
    } finally {
      if (exportPending.current === controller) {
        exportPending.current = null;
        setExporting(false);
      }
    }
  }

  async function load(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (pending.current) return;
    cancelExport();
    if (!aiUsageWindow(from, until)) {
      setState({ kind: 'error', message: 'اختر تاريخ نهاية بعد البداية بفترة لا تتجاوز ٣١ يومًا.' });
      return;
    }
    const controller = new AbortController();
    pending.current = controller;
    setState({ kind: 'loading' });
    try {
      const params = new URLSearchParams({ from, until });
      const { data, exportFingerprint } = await apiFetch<{ data: UsageReport; exportFingerprint?: string }>(
        AI_USAGE_REPORT_ENDPOINT + '?' + params, { cache: 'no-store', signal: controller.signal },
      );
      if (!controller.signal.aborted) setState({ kind: 'loaded', report: data, exportFingerprint });
    } catch (error) {
      const message = error instanceof ApiError && error.status === 403
        ? 'تقرير استخدام المساعد غير متاح ضمن صلاحيات حسابك أو نطاقه الحالي.'
        : 'تعذّر التحقق من اكتمال سجل الاستخدام. جرّب تقليص الفترة أو تحميل التقرير مرة أخرى.';
      if (!controller.signal.aborted) setState({ kind: 'error', message });
    } finally {
      if (pending.current === controller) pending.current = null;
    }
  }

  const reset = () => {
    cancelExport();
    setState({ kind: 'idle' });
  };
  return <section aria-labelledby="ai-usage-title" className="space-y-4 rounded-2xl border border-slate-200 bg-white p-5 sm:p-6">
    <div>
      <h2 id="ai-usage-title" className="text-base font-bold text-slate-900">{title}</h2>
      <p className="mt-1 text-xs text-slate-600">يعرض المحاولات المسجّلة لمحطة حسابك وقسمه.</p>
    </div>
    <form onSubmit={load} aria-describedby="ai-usage-period-note" className="max-w-2xl space-y-2">
      <fieldset disabled={state.kind === 'loading'} className="grid gap-2 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] sm:items-end">
        <label className="min-w-0 space-y-1 text-sm font-semibold text-slate-700">
          <span>من تاريخ</span>
          <GregorianDateField className={field} type="date" dir="ltr" required value={from}
            onChange={event => { setFrom(event.target.value); reset(); }} />
        </label>
        <label className="min-w-0 space-y-1 text-sm font-semibold text-slate-700">
          <span>حتى تاريخ (غير شامل)</span>
          <GregorianDateField className={field} type="date" dir="ltr" required value={until}
            onChange={event => { setUntil(event.target.value); reset(); }} />
        </label>
        <button type="submit" className="min-h-11 rounded-lg bg-blue-600 px-4 text-sm font-semibold text-white hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60">
          عرض التقرير
        </button>
      </fieldset>
      <p id="ai-usage-period-note" className="text-xs text-slate-600">تُحسب الأيام بتوقيت UTC، حتى {count.format(AI_USAGE_MAX_DAYS)} يومًا.</p>
    </form>
    {state.kind === 'loading' && <p role="status" className="text-sm text-slate-700">جارٍ تحميل التقرير…</p>}
    {state.kind === 'error' && <p role="alert" className="text-sm text-rose-700">{state.message}</p>}
    {state.kind === 'loaded' && <>
      {state.exportFingerprint && <div className="flex flex-wrap items-center gap-2">
        {(['csv', 'pdf'] as const).map(format => <button key={format} type="button" disabled={exporting}
          onClick={() => void exportReport(format, state)}
          className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60">
          تصدير {format.toUpperCase()}
        </button>)}
        {exporting && <span role="status" className="text-sm text-slate-600">جارٍ التحقق من التقرير…</span>}
      </div>}
      {exportError && <p role="alert" className="text-sm text-rose-700">{exportError}</p>}
      <UsageResults report={state.report} />
    </>}
    <AiUsageSchedule />
  </section>;
}
