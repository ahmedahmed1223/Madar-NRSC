import { Router } from 'express';
import { z } from 'zod';
import { AI_USAGE_REPORT_PERMISSION, aiUsageWindow, type AiAdminUsageReport } from '../shared/aiAdminUsageReport';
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
  return { stationId, departmentId, stationName: station.name, departmentName: department.name };
}

function authorizeReport(db: NewsroomDatabase, initial: AuthContext) {
  return db.transaction(() => {
    const current = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, true);
    const scope = current && aiAdminUsageReportScope(db, current);
    if (!scope || scope.stationId !== initial.user.stationId || scope.departmentId !== initial.user.departmentId) return null;
    return { ...scope, databaseId: db.getMeta('db_id') };
  });
}

async function readReport(db: NewsroomDatabase, initial: AuthContext, dates: z.infer<typeof filters>,
  window: { from: number; until: number },
) {
  try {
    const scope = authorizeReport(db, initial);
    if (!scope || (dates.stationId !== undefined && dates.stationId !== scope.stationId) ||
        (dates.departmentId !== undefined && dates.departmentId !== scope.departmentId)) return forbidden;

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
    const confirmed = authorizeReport(db, initial);
    if (!confirmed) return forbidden;
    if (confirmed.databaseId !== scope.databaseId) return unavailable;
    const data: AiAdminUsageReport = {
      coverage: 'recorded-attempts-only', from: dates.from, until: dates.until,
      scope: { stationName: confirmed.stationName, departmentName: confirmed.departmentName },
      reservations, totals: report.totals, providers: report.providers,
    };
    return { kind: 'complete', data } as const;
  } catch {
    return unavailable;
  }
}

export function aiAdminUsageRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  });
  const guard = [requireAuth, requirePermission(AI_USAGE_REPORT_PERMISSION)];
  const accessDenied = { success: false, code: 'FORBIDDEN', error: 'تقرير استخدام المساعد غير متاح ضمن صلاحيات حسابك أو نطاقه الحالي' };
  router.get('/availability', ...guard, (req, res) => {
    if (!authorizeReport(db, req.auth!)) return res.status(403).json(accessDenied);
    return res.json({ success: true, data: { available: true } });
  });
  router.get('/', ...guard, async (req, res) => {
    const filter = filters.safeParse(req.query);
    const dates = filter.success ? filter.data : null;
    const window = dates && aiUsageWindow(dates.from, dates.until);
    if (!dates || !window) return res.status(400).json({
      success: false, code: 'AI_USAGE_PERIOD_INVALID', error: 'فلاتر تقرير استخدام المساعد غير صالحة',
    });
    const report = await readReport(db, req.auth!, dates, window);
    if (report.kind === 'forbidden') return res.status(403).json(accessDenied);
    if (report.kind !== 'complete') return res.status(503).json({
      success: false, code: 'AI_USAGE_UNAVAILABLE', error: 'تعذّر التحقق من اكتمال سجل الاستخدام للفترة المطلوبة',
    });
    return res.json({ success: true, data: report.data });
  });
  return router;
}
