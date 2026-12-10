import { Router } from 'express';
import { z } from 'zod';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { aiUsageRequestScope, canonicalAiUsageAttempt, rollupAiUsage, type AiUsageAttempt } from './aiUsageRollup';
import type { NewsroomDatabase } from './db';

const period = z.strictObject({ from: z.iso.date(), until: z.iso.date() });
const maxRange = 31 * 86_400_000;
const maxScopeFacts = 5000;
const unavailable = { kind: 'unavailable' } as const;

function readPersonalUsage(db: NewsroomDatabase, initial: AuthContext, filter: { from: number; until: number }) {
  try {
    return db.transaction(() => {
      const session = db.getSession(initial.sessionId, true);
      if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) {
        return { kind: 'forbidden' } as const;
      }
      const current = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId });
      if (!current || current.user.stationId !== initial.user.stationId ||
          current.user.departmentId !== initial.user.departmentId) return { kind: 'forbidden' } as const;
      const scope = aiUsageRequestScope({
        actorId: current.user.id,
        stationId: current.user.stationId ?? null,
        departmentId: current.user.departmentId ?? null,
      });
      const retentionFloor = db.getAiUsageRetentionFloor();
      if (retentionFloor !== null && filter.from < retentionFloor) return unavailable;
      const stored = db.readAiUsageFacts(scope, maxScopeFacts + 1);
      if (db.getAiUsageRetentionFloor() !== retentionFloor) return unavailable;
      if (stored.length > maxScopeFacts) return unavailable;
      const rows: AiUsageAttempt[] = [];
      for (const record of stored) {
        if (typeof record.fact !== 'string') return unavailable;
        const raw = JSON.parse(record.fact);
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return unavailable;
        const fact = canonicalAiUsageAttempt(raw);
        if (!fact || aiUsageRequestScope(fact) !== scope ||
            fact.requestId !== record.request_id || fact.attemptId !== record.attempt_id) return unavailable;
        rows.push(fact);
      }

      const report = rollupAiUsage({ complete: true, rows }, {
        kind: 'personal', actorId: current.user.id, modelCatalog: {},
      }, filter);
      if (report.kind !== 'complete') return unavailable;
      return { kind: 'complete', totals: report.totals, providers: report.providers } as const;
    });
  } catch {
    // A missing or invalid ledger is distinct from an empty recorded period.
    return unavailable;
  }
}

export function aiPersonalUsageRouter(db: NewsroomDatabase) {
  const router = Router();
  router.get('/me', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, requireAuth, (req, res) => {
    const filter = period.safeParse(req.query);
    const dates = filter.success ? filter.data : null;
    const from = dates ? Date.parse(dates.from) : NaN;
    const until = dates ? Date.parse(dates.until) : NaN;
    if (!dates || !Number.isFinite(from) || from < 0 || !Number.isFinite(until) || until <= from || until - from > maxRange) {
      return res.status(400).json({ success: false, code: 'AI_USAGE_PERIOD_INVALID', error: 'فترة بيان استخدام المساعد غير صالحة' });
    }
    const result = readPersonalUsage(db, req.auth!, { from, until });
    if (result.kind === 'forbidden') {
      return res.status(403).json({ success: false, code: 'FORBIDDEN', error: 'تغيّر نطاق الوصول إلى سجل استخدام المساعد' });
    }
    if (result.kind !== 'complete') {
      return res.status(503).json({ success: false, code: 'AI_USAGE_UNAVAILABLE', error: 'تعذّر التحقق من سجل استخدام المساعد' });
    }
    return res.json({ success: true, data: {
      coverage: 'recorded-attempts-only', from: dates.from, until: dates.until,
      totals: result.totals, providers: result.providers,
    } });
  });
  return router;
}
