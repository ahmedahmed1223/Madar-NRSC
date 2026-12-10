import { useEffect, useRef, useState } from 'react';
import { CalendarClock, Download, RefreshCw } from 'lucide-react';
import {
  AI_USAGE_SCHEDULE_CSV_ENDPOINT, AI_USAGE_SCHEDULE_ENDPOINT, aiUsageCsvFilename,
  type AiUsageExportCadence, type AiUsageExportSchedule,
} from '../../shared/aiAdminUsageReport';
import { ApiError, apiFetch, downloadReportFile } from '../../services/http';

const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-60';

export function AiUsageSchedule() {
  const [saved, setSaved] = useState<AiUsageExportSchedule | null>();
  const [cadence, setCadence] = useState<AiUsageExportCadence | ''>('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [error, setError] = useState('');
  const pending = useRef<AbortController | null>(null);

  async function act(action: 'load' | 'save' | 'download') {
    if (pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setBusy(true);
    setStatus('');
    setError('');
    try {
      if (action === 'download') {
        const report = saved?.lastReport;
        if (report) await downloadReportFile(
          AI_USAGE_SCHEDULE_CSV_ENDPOINT, { until: report.until }, aiUsageCsvFilename(report), controller.signal,
        );
        return;
      }
      const { data } = await apiFetch<{ data: AiUsageExportSchedule | null }>(
        AI_USAGE_SCHEDULE_ENDPOINT, {
          cache: 'no-store', signal: controller.signal,
          ...(action === 'save' ? { method: 'PUT', json: { cadence: cadence || null } } : {}),
        },
      );
      if (controller.signal.aborted) return;
      setSaved(data);
      setCadence(data?.cadence ?? '');
      if (action === 'save') setStatus(data ? 'حُفظت الجدولة.' : 'أُوقفت الجدولة وأُزيل تقريرها المحفوظ.');
    } catch (cause) {
      if (controller.signal.aborted) return;
      if (cause instanceof ApiError && [403, 404].includes(cause.status)) {
        setSaved(undefined);
        return;
      }
      setError(cause instanceof ApiError && cause.code === 'AI_USAGE_REPORT_CHANGED'
        ? 'تغيّر التقرير المتاح. حدّث الحالة وأعد التنزيل.'
        : 'تعذّر إكمال الإجراء. جرّب تحديث الحالة.');
    } finally {
      if (pending.current === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }

  useEffect(() => {
    void act('load');
    return () => {
      pending.current?.abort();
      pending.current = null;
    };
  }, []);

  if (saved === undefined && !error) return null;
  const lastReport = saved?.lastReport;
  return (
    <section aria-labelledby="ai-usage-schedule-title" className="space-y-3 border-t border-slate-200 pt-4">
      <header>
        <h3 id="ai-usage-schedule-title" className="flex items-center gap-2 text-sm font-bold text-slate-900">
          <CalendarClock size={18} aria-hidden="true" /> تصدير مجدول
        </h3>
        <p className="mt-1 text-xs text-slate-600">يجهّز مدار ملف CSV لآخر أسبوع أو شهر مكتمل بتوقيت UTC.</p>
      </header>
      {saved !== undefined && <form className="flex flex-wrap items-end gap-2" onSubmit={event => { event.preventDefault(); void act('save'); }}>
        <label className="space-y-1 text-sm text-slate-700">
          <span className="block font-semibold">التكرار</span>
          <select value={cadence} disabled={busy} onChange={event => setCadence(event.target.value as typeof cadence)}
            className="min-h-11 rounded-lg border border-slate-300 bg-white px-3 focus-visible:outline-2 focus-visible:outline-blue-600">
            <option value="">متوقف</option>
            <option value="weekly">أسبوعي</option>
            <option value="monthly">شهري</option>
          </select>
        </label>
        <button type="submit" className={button} disabled={busy || cadence === (saved?.cadence ?? '')}>حفظ الجدولة</button>
      </form>}
      <div className="flex flex-wrap items-center gap-2">
        <button type="button" className={button} onClick={() => void act('load')} disabled={busy}>
          <RefreshCw size={16} aria-hidden="true" /> تحديث الحالة
        </button>
        {lastReport && <button type="button" className={button} onClick={() => void act('download')} disabled={busy}>
          <Download size={16} aria-hidden="true" /> تنزيل آخر تقرير CSV
        </button>}
      </div>
      {lastReport ? <p className="text-xs text-slate-600">الفترة من <bdi>{lastReport.from}</bdi> حتى <bdi>{lastReport.until}</bdi> (غير شامل).</p>
        : saved && <p className="text-xs text-slate-600">الجدولة مفعّلة ويظهر رابط التنزيل عند اكتمال التقرير.</p>}
      {status && <p role="status" className="text-xs text-slate-700">{status}</p>}
      {error && <p role="alert" className="text-xs text-rose-700">{error}</p>}
    </section>
  );
}
