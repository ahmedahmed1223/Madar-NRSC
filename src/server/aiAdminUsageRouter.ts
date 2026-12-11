import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { AI_USAGE_EXPORT_PERMISSION, AI_USAGE_REPORT_PERMISSION, aiUsageCsvFilename, aiUsageWindow, type AiAdminUsageReport } from '../shared/aiAdminUsageReport';
import { aiAdminUsageCsv } from './aiAdminUsageCsv';
import { requireAuth, requirePermission } from './auth';
import { authorizeReport, filters, readReport } from './aiAdminUsageReports';
import { readAiUsageExportSchedule, readLatestAiUsageExport } from './aiUsageExportSchedule';
import type { NewsroomDatabase } from './db';
import type { SyncService } from './sync';

const scheduleRequest = z.strictObject({ cadence: z.enum(['weekly', 'monthly']).nullable() });
const latestRequest = z.strictObject({ until: z.iso.date() });
const exportRequest = filters.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const invalidFilters = { success: false, code: 'AI_USAGE_PERIOD_INVALID', error: 'فلاتر تقرير استخدام المساعد غير صالحة' };
const accessDenied = { success: false, code: 'FORBIDDEN', error: 'تقرير استخدام المساعد غير متاح ضمن صلاحيات حسابك أو نطاقه الحالي' };
const incompleteReport = { success: false, code: 'AI_USAGE_UNAVAILABLE', error: 'تعذّر التحقق من اكتمال سجل الاستخدام للفترة المطلوبة' };
function sendCsv(res: Response, report: Pick<AiAdminUsageReport, 'from' | 'until'>, csv: string) {
  res.set({
    'Cache-Control': 'private, no-store, max-age=0',
    'Pragma': 'no-cache',
    'X-Content-Type-Options': 'nosniff',
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': 'attachment; filename="' + aiUsageCsvFilename(report) + '"',
  });
  res.end(csv);
}

export function aiAdminUsageRouter(db: NewsroomDatabase, enabled: boolean | (() => boolean), sync: Pick<SyncService, 'runBusiness'>) {
  const isEnabled = () => typeof enabled === 'function' ? enabled() : enabled;
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/availability', requireAuth, (req, res) => {
    const available = isEnabled() && authorizeReport(db, req.auth!) !== null;
    return res.json({ success: true, data: { available } });
  });
  router.use((_req, res, next) => {
    if (!isEnabled()) return res.status(404).json({ success: false, error: 'تقرير استخدام المساعد معطّل.' });
    next();
  });

  const guard = [requireAuth, requirePermission(AI_USAGE_REPORT_PERMISSION)];
  router.get('/', ...guard, async (req, res) => {
    const filter = filters.safeParse(req.query);
    const dates = filter.success ? filter.data : null;
    const window = dates && aiUsageWindow(dates.from, dates.until);
    if (!dates || !window) return res.status(400).json(invalidFilters);
    const report = await readReport(db, dates, window, () => isEnabled() ? authorizeReport(db, req.auth!) : null);
    if (report.kind === 'forbidden') return res.status(403).json(accessDenied);
    if (report.kind !== 'complete') return res.status(503).json(incompleteReport);
    return res.json({ success: true, data: report.data, exportFingerprint: report.exportFingerprint });
  });
  const exportGuard = [...guard, requirePermission(AI_USAGE_EXPORT_PERMISSION)];
  router.get('/schedule', ...exportGuard, (req, res) =>
    res.json({ success: true, data: readAiUsageExportSchedule(db, req.auth!) }));
  router.put('/schedule', ...exportGuard, async (req, res) => {
    const request = scheduleRequest.safeParse(req.body);
    if (!request.success) return res.status(400).json({ success: false, error: 'اختر دورية صالحة لتقرير الاستخدام' });
    const data = await sync.runBusiness(req.auth!, {
      kind: 'changeAiUsageExportSchedule', input: { cadence: request.data.cadence ?? null },
    }, req.ip);
    return res.json({ success: true, data });
  });
  router.post('/schedule/latest.csv', ...exportGuard, (req, res) => {
    const request = latestRequest.safeParse(req.body);
    if (!request.success) return res.status(400).json(invalidFilters);
    const report = readLatestAiUsageExport(db, req.auth!);
    if (!report || report.until !== request.data.until) return res.status(409).json({
      success: false, code: 'AI_USAGE_REPORT_CHANGED', error: 'حدّث حالة الجدولة للحصول على أحدث تقرير متاح.',
    });
    sendCsv(res, report, report.csv);
  });
  const authorizedExport = (send: (res: Response, data: AiAdminUsageReport) => void): RequestHandler => async (req, res) => {
    const filter = exportRequest.safeParse(req.body);
    const dates = filter.success ? filter.data : null;
    const window = dates && aiUsageWindow(dates.from, dates.until);
    if (!dates || !window) return res.status(400).json(invalidFilters);
    const report = await readReport(db, dates, window, () => isEnabled() ? authorizeReport(db, req.auth!, true) : null);
    if (report.kind === 'forbidden') return res.status(403).json(accessDenied);
    if (report.kind !== 'complete') return res.status(503).json(incompleteReport);
    if (report.exportFingerprint !== dates.fingerprint) return res.status(409).json({
      success: false, code: 'AI_USAGE_REPORT_CHANGED', error: 'تغيّر التقرير. حدّث العرض قبل التصدير.',
    });
    send(res, report.data);
  };
  router.post('/export.csv', ...exportGuard, authorizedExport((res, data) => sendCsv(res, data, aiAdminUsageCsv(data))));
  router.post('/export.pdf/authorize', ...exportGuard, authorizedExport(res => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.status(204).end();
  }));
  return router;
}
