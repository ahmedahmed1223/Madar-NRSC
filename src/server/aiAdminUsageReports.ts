import { createHash } from 'node:crypto';
import { z } from 'zod';
import { AI_USAGE_EXPORT_PERMISSION, type AiAdminUsageReport } from '../shared/aiAdminUsageReport';
import { findUserRole } from '../shared/rbac';
import { canOpenAiUsageReport } from '../shared/screens';
import { departmentsAtStation, departmentsOf } from '../shared/departments';
import { stationsOf } from '../shared/stations';
import { currentBusinessActor, type AuthContext } from './auth';
import { aiUsageRequestScope, canonicalAiUsageAttempt, rollupAiUsage, type AiUsageAttempt } from './aiUsageRollup';
import { formatAiMoney, parseAiMoney } from './aiUsageMoney';

export function serviceCosts(rows: AiUsageAttempt[], pending: Set<AiUsageAttempt>) {
  const groups = new Map<string, Map<string, AiUsageAttempt[]>>();
  for (const row of rows) {
    const group = row.feature === 'GENERAL_CHAT' ? 'المحادثة' : row.feature?.startsWith('AGENT_') ? 'الوكلاء'
      : row.feature === 'WEB_SEARCH' ? 'بحث الويب' : row.feature === 'ATTACHMENT' ? 'استخراج المرفقات محليًا'
      : row.feature === 'VOICE_SPEECH' ? 'قراءة الردود' : row.feature === 'POSTER_IMAGE' ? 'صور الجرافيك' : 'خدمات أخرى';
    const requests = groups.get(group) ?? new Map<string, AiUsageAttempt[]>();
    groups.set(group, requests);
    const id = JSON.stringify([aiUsageRequestScope(row), row.requestId]);
    if (!requests.has(id)) requests.set(id, []);
    requests.get(id)!.push(row);
  }
  return Array.from(groups, ([group, requests]) => {
    let successes = 0, retries = 0, count = 0, oldest: number | undefined;
    let complete = true, sum = 0n;
    for (const attempts of requests.values()) {
      retries += attempts.length - 1;
      const success = attempts.some(a => a.outcome === 'success');
      if (success) successes++;
      for (const attempt of attempts) {
        if (pending.has(attempt)) {
          count++;
          oldest = Math.min(oldest ?? attempt.at, attempt.at);
        }
        if (!success) continue;
        const value = attempt.cost.kind === 'actual' && attempt.cost.currency === 'USD' ? parseAiMoney(attempt.cost.amount) : null;
        if (value === null) complete = false;
        else sum += value;
      }
    }
    return { group, successes, retries, pending: count, oldest,
      averageUsd: complete && successes ? formatAiMoney((sum + BigInt(Math.floor(successes / 2))) / BigInt(successes)) : null };
  });
}
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';

const scopeId = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
export const filters = z.strictObject({
  from: z.iso.date(), until: z.iso.date(),
  stationId: scopeId.optional(), departmentId: scopeId.optional(),
});
const maxFacts = 5000;
const unavailable = { kind: 'unavailable' } as const;
const forbidden = { kind: 'forbidden' } as const;

export function aiAdminUsageReportScope(db: NewsroomDatabase, auth: AuthContext) {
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

export function authorizeReport(db: NewsroomDatabase, initial: AuthContext, requireExport = false) {
  return db.transaction(() => {
    const current = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, true);
    if (!current) return null;
    const scope = aiAdminUsageReportScope(db, current);
    const canExport = current.can(AI_USAGE_EXPORT_PERMISSION);
    if (!scope || scope.stationId !== initial.user.stationId || scope.departmentId !== initial.user.departmentId ||
        (requireExport && !canExport)) return null;
    return { ...scope, canExport, userId: current.user.id, databaseId: db.getMeta('db_id') };
  });
}

export async function readReport(
  db: NewsroomDatabase, dates: z.infer<typeof filters>, window: { from: number; until: number },
  authorize: () => ReturnType<typeof authorizeReport>,
) {
  try {
    const scope = authorize();
    if (!scope || (dates.stationId !== undefined && dates.stationId !== scope.stationId) ||
        (dates.departmentId !== undefined && dates.departmentId !== scope.departmentId)) return forbidden;
    if (scope.retentionFloor !== null && window.from < scope.retentionFloor) return unavailable;

    // A read-pool query can wait without holding the session or the canonical writer lock.
    const stored = await db.readAiAdminUsageFacts(scope.stationId, scope.departmentId, window.from, window.until, maxFacts + 1);
    if (stored.length > maxFacts) return unavailable;
    const rows: AiUsageAttempt[] = [];
    let reservations = 0;
    const pending = new Set<AiUsageAttempt>();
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
        pending.add(fact);
      } else if (record.state !== 'settled') return unavailable;
      rows.push(fact);
    }

    const report = rollupAiUsage({ complete: true, rows }, { kind: 'scoped', pairs: [scope], modelCatalog: {} }, window);
    if (report.kind !== 'complete') return unavailable;
    const confirmed = authorize();
    if (!confirmed) return forbidden;
    if (confirmed.databaseId !== scope.databaseId || confirmed.retentionFloor !== scope.retentionFloor) return unavailable;
    const data: AiAdminUsageReport = {
      coverage: 'recorded-attempts-only', from: dates.from, until: dates.until,
      scope: { stationName: confirmed.stationName, departmentName: confirmed.departmentName },
      reservations, totals: report.totals, providers: report.providers, services: serviceCosts(rows, pending),
    };
    // This digest only detects changes to the viewed aggregate. Both permissions are checked independently.
    const exportFingerprint = confirmed.canExport ? createHash('sha256')
      .update(JSON.stringify([confirmed.userId, confirmed.databaseId, confirmed.stationId, confirmed.departmentId, data]))
      .digest('hex') : undefined;
    return { kind: 'complete', data, exportFingerprint } as const;
  } catch {
    return unavailable;
  }
}
