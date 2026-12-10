import { createHash } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { AI_USAGE_EXPORT_PERMISSION, AI_USAGE_REPORT_PERMISSION, aiUsageCsvFilename, aiUsageWindow, type AiAdminUsageReport } from '../shared/aiAdminUsageReport';
import { aiAdminUsageCsv } from './aiAdminUsageCsv';
import { findUserRole } from '../shared/rbac';
import { canOpenAiUsageReport } from '../shared/screens';
import { departmentsAtStation, departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { currentBusinessActor, requireAuth, requirePermission, type AuthContext } from './auth';
import { aiUsageRequestScope, canonicalAiUsageAttempt, rollupAiUsage, type AiUsageAttempt } from './aiUsageRollup';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';

const scopeId = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const filters = z.strictObject({
  from: z.iso.date(), until: z.iso.date(),
  stationId: scopeId.optional(), departmentId: scopeId.optional(),
});
const exportRequest = filters.extend({ fingerprint: z.string().regex(/^[a-f0-9]{64}$/) });
const invalidFilters = { success: false, code: 'AI_USAGE_PERIOD_INVALID', error: 'فلاتر تقرير استخدام المساعد غير صالحة' };
const accessDenied = { success: false, code: 'FORBIDDEN', error: 'تقرير استخدام المساعد غير متاح ضمن صلاحيات حسابك أو نطاقه الحالي' };
const incompleteReport = { success: false, code: 'AI_USAGE_UNAVAILABLE', error: 'تعذّر التحقق من اكتمال سجل الاستخدام للفترة المطلوبة' };
const maxFacts = 5000;
const unavailable = { kind: 'unavailable' } as const;
const forbidden = { kind: 'forbidden' } as const;

function aiAdminUsageReportScope(db: NewsroomDatabase, auth: AuthContext) {
  const { role, stationId, departmentId } = auth.user;
  if (!canOpenAiUsageReport(findUserRole(auth.user, auth.roles), auth.can, role === 'SUPER_ADMIN') ||
      !stationId || !departmentId || !moduleAllowed(auth, 'reports', stationId)) return null;
  const settings = db.getRow('settings', 'singleton')?.d;
  const station = stationsOf(settings).find(row => row.id === stationId);
  const department = departmentsAtStation(stationId, departmentsOf(settings)).find(row => row.id === departmentId);
  if (!station || !department) return null;
  return { stationId, departmentId, stationName: station.name, departmentName: department.name,
    retentionFloor: db.getAiUsageRetentionFloor() };
}

function authorizeReport(db: NewsroomDatabase, initial: AuthContext, requireExport = false) {
  return db.transaction(() => {
    const current = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, true);
    if (!current) return null;
    const scope = aiAdminUsageReportScope(db, current);
    const canExport = current.can(AI_USAGE_EXPORT_PERMISSION);
    if (!scope || scope.stationId !== initial.user.stationId || scope.departmentId !== initial.user.departmentId ||
        (requireExport && !canExport)) return null;
    return { ...scope, canExport, databaseId: db.getMeta('db_id') };
  });
}

async function readReport(db: NewsroomDatabase, initial: AuthContext, dates: z.infer<typeof filters>,
  window: { from: number; until: number }, requireExport = false,
) {
  try {
    const scope = authorizeReport(db, initial, requireExport);
    if (!scope || (dates.stationId !== undefined && dates.stationId !== scope.stationId) ||
        (dates.departmentId !== undefined && dates.departmentId !== scope.departmentId)) return forbidden;
    if (scope.retentionFloor !== null && window.from < scope.retentionFloor) return unavailable;

    // A read-pool query can wait without holding the session or the canonical writer lock.
    const stored = await db.readAiAdminUsageFacts(scope.stationId, scope.departmentId, window.from, window.until, maxFacts + 1);
    if (stored.length > maxFacts) return unavailable;
    const rows: AiUsageAttempt[] = [];
    let reservations = 0;
    for (const record of stored) {
      if (typeof record.fact !== 'string') return unavailable;
      const raw = JSON.parse(record.fact);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return unavailable;
      const fact = canonicalAiUsageAttempt(raw);
      if (!fact || aiUsageRequestScope(fact) !== record.scope || fact.stationId !== scope.stationId ||
          fact.departmentId !== scope.departmentId || fact.requestId !== record.request_id ||
          fact.attemptId !== record.attempt_id || fact.at < window.from || fact.at >= window.until) return unavailable;
      if (record.state === 'reserved') {
        if (fact.outcome !== 'unknown' || fact.cost.kind !== 'unknown' || Object.keys(fact.usage).length) return unavailable;
        reservations++;
      } else if (record.state !== 'settled') return unavailable;
      rows.push(fact);
    }

    const report = rollupAiUsage({ complete: true, rows }, { kind: 'scoped', pairs: [scope], modelCatalog: {} }, window);
    if (report.kind !== 'complete') return unavailable;
    const confirmed = authorizeReport(db, initial, requireExport);
    if (!confirmed) return forbidden;
    if (confirmed.databaseId !== scope.databaseId || confirmed.retentionFloor !== scope.retentionFloor) return unavailable;
    const data: AiAdminUsageReport = {
      coverage: 'recorded-attempts-only', from: dates.from, until: dates.until,
      scope: { stationName: confirmed.stationName, departmentName: confirmed.departmentName },
      reservations, totals: report.totals, providers: report.providers,
    };
    // This digest only detects changes to the viewed aggregate. Both permissions are checked independently.
    const exportFingerprint = confirmed.canExport ? createHash('sha256')
      .update(JSON.stringify([initial.user.id, confirmed.databaseId, confirmed.stationId, confirmed.departmentId, data]))
      .digest('hex') : undefined;
    return { kind: 'complete', data, exportFingerprint } as const;
  } catch {
    return unavailable;
  }
}

export function aiAdminUsageRouter(db: NewsroomDatabase, enabled: boolean) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  router.get('/availability', requireAuth, (req, res) => {
    const available = enabled && authorizeReport(db, req.auth!) !== null;
    return res.json({ success: true, data: { available } });
  });
  if (!enabled) return router;

  const guard = [requireAuth, requirePermission(AI_USAGE_REPORT_PERMISSION)];
  router.get('/', ...guard, async (req, res) => {
    const filter = filters.safeParse(req.query);
    const dates = filter.success ? filter.data : null;
    const window = dates && aiUsageWindow(dates.from, dates.until);
    if (!dates || !window) return res.status(400).json(invalidFilters);
    const report = await readReport(db, req.auth!, dates, window);
    if (report.kind === 'forbidden') return res.status(403).json(accessDenied);
    if (report.kind !== 'complete') return res.status(503).json(incompleteReport);
    return res.json({ success: true, data: report.data, exportFingerprint: report.exportFingerprint });
  });
  const exportGuard = [...guard, requirePermission(AI_USAGE_EXPORT_PERMISSION)];
  const authorizedExport = (send: (res: Response, data: AiAdminUsageReport) => void): RequestHandler => async (req, res) => {
    const filter = exportRequest.safeParse(req.body);
    const dates = filter.success ? filter.data : null;
    const window = dates && aiUsageWindow(dates.from, dates.until);
    if (!dates || !window) return res.status(400).json(invalidFilters);
    const report = await readReport(db, req.auth!, dates, window, true);
    if (report.kind === 'forbidden') return res.status(403).json(accessDenied);
    if (report.kind !== 'complete') return res.status(503).json(incompleteReport);
    if (report.exportFingerprint !== dates.fingerprint) return res.status(409).json({
      success: false, code: 'AI_USAGE_REPORT_CHANGED', error: 'تغيّر التقرير. حدّث العرض قبل التصدير.',
    });
    send(res, report.data);
  };
  router.post('/export.csv', ...exportGuard, authorizedExport((res, data) => {
    const csv = aiAdminUsageCsv(data);
    res.set({
      'Cache-Control': 'private, no-store, max-age=0',
      'Pragma': 'no-cache',
      'X-Content-Type-Options': 'nosniff',
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="' + aiUsageCsvFilename(data) + '"',
    });
    res.end(csv);
  }));
  router.post('/export.pdf/authorize', ...exportGuard, authorizedExport(res => {
    res.setHeader('Cache-Control', 'private, no-store, max-age=0');
    res.status(204).end();
  }));
  return router;
}
