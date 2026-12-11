import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  AI_USAGE_EXPORT_PERMISSION, UTC_DAY_MS, aiUsageWindow, type AiAdminUsageReport,
  type AiUsageExportCadence, type AiUsageExportSchedule,
} from '../shared/aiAdminUsageReport';
import { aiAdminUsageCsv } from './aiAdminUsageCsv';
import { aiAdminUsageReportScope, authorizeReport, readReport } from './aiAdminUsageReports';
import { lockSavedAiUsageReportPolicy } from './aiServicePreferences';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';

const schedulePrefix = 'ai_usage.export_schedule.';
const reportPrefix = 'ai_usage.scheduled_report.v1.';
const reportKey = (userId: string) => reportPrefix + userId;
const reportFileSchema = z.object({ csv: z.string().min(1), expiresAt: z.iso.datetime() });
const scheduleKey = (userId: string) => schedulePrefix + userId;
const scheduleSchema = z.strictObject({
  version: z.uuid(), userId: z.string().min(1), databaseId: z.string().min(1),
  stationId: z.string().min(1), departmentId: z.string().min(1), cadence: z.enum(['weekly', 'monthly']),
  lastReport: z.strictObject({ from: z.iso.date(), until: z.iso.date(), generatedAt: z.iso.datetime() }).nullable(),
});
type StoredSchedule = z.infer<typeof scheduleSchema>;

function parseSchedule(raw: string | null) {
  if (!raw) return null;
  try {
    const parsed = scheduleSchema.safeParse(JSON.parse(raw));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function matchesScope(schedule: StoredSchedule, scope: NonNullable<ReturnType<typeof authorizeReport>>) {
  return schedule.userId === scope.userId && schedule.stationId === scope.stationId &&
    schedule.departmentId === scope.departmentId && schedule.databaseId === scope.databaseId;
}

function scheduledAuthority(db: NewsroomDatabase, schedule: StoredSchedule) {
  const user = db.getRow('users', schedule.userId)?.d;
  if (!user || user.isActive === false || user.deletedAt || db.getCredentials(user.id)?.mustChangePassword) return null;
  const auth = buildAuthContext(db, user, '');
  if (!auth.can(AI_USAGE_EXPORT_PERMISSION)) return null;
  const scope = aiAdminUsageReportScope(db, auth);
  if (!scope) return null;
  const result = { ...scope, canExport: true, userId: user.id, databaseId: db.getMeta('db_id') };
  return matchesScope(schedule, result) ? result : null;
}

function scheduleAccessError() {
  return new BusinessWriteError(403, 'جدولة تقارير الاستخدام غير متاحة ضمن صلاحيات حسابك أو نطاقه الحالي', 'FORBIDDEN');
}

function clearSchedule(db: NewsroomDatabase, userId: string) {
  db.setMeta(scheduleKey(userId), '');
  db.setMeta(reportKey(userId), '{}');
}

function viewSchedule(schedule: StoredSchedule, retentionFloor: number | null): AiUsageExportSchedule {
  const report = schedule.lastReport;
  return {
    cadence: schedule.cadence,
    lastReport: report && (retentionFloor === null || Date.parse(report.from) >= retentionFloor) ? report : null,
  };
}

export function changeAiUsageExportSchedule(
  { db, auth }: { db: NewsroomDatabase; auth: AuthContext },
  { cadence }: { cadence: AiUsageExportCadence | null },
) {
  const access = authorizeReport(db, auth, true);
  if (!access) throw scheduleAccessError();
  const scope = { ...access, databaseId: access.databaseId ?? db.dbId };
  const key = scheduleKey(scope.userId);
  const previous = parseSchedule(db.lockMeta(key, ''));
  if (!cadence) {
    if (previous) clearSchedule(db, scope.userId);
    return null;
  }
  if (previous && previous.cadence === cadence && matchesScope(previous, scope))
    return viewSchedule(previous, scope.retentionFloor);
  const schedule: StoredSchedule = {
    version: randomUUID(), cadence, userId: scope.userId, databaseId: scope.databaseId,
    stationId: scope.stationId, departmentId: scope.departmentId, lastReport: null,
  };
  db.setMeta(key, JSON.stringify(schedule));
  db.setMeta(reportKey(scope.userId), '{}');
  return viewSchedule(schedule, scope.retentionFloor);
}

export function readAiUsageExportSchedule(db: NewsroomDatabase, auth: AuthContext) {
  return db.transaction(() => {
    const scope = authorizeReport(db, auth, true);
    if (!scope) throw scheduleAccessError();
    const schedule = parseSchedule(db.getMeta(scheduleKey(scope.userId)));
    return schedule && matchesScope(schedule, scope) ? viewSchedule(schedule, scope.retentionFloor) : null;
  });
}

export function readLatestAiUsageExport(db: NewsroomDatabase, auth: AuthContext) {
  return db.transaction(() => {
    const scope = authorizeReport(db, auth, true);
    if (!scope) throw scheduleAccessError();
    const schedule = parseSchedule(db.getMeta(scheduleKey(scope.userId)));
    if (!schedule || !matchesScope(schedule, scope)) return null;
    const report = viewSchedule(schedule, scope.retentionFloor).lastReport;
    const storedFile = report && db.getMeta(reportKey(scope.userId));
    if (!report || !storedFile) return null;
    try {
      const file = reportFileSchema.safeParse(JSON.parse(storedFile));
      return file.success ? { ...report, csv: file.data.csv } : null;
    } catch { return null; }
  });
}

export function pruneAiUsageExportFiles(db: NewsroomDatabase, coverageFloor: number) {
  db.pruneExpiringMetadata(reportPrefix, new Date(coverageFloor).toISOString());
}

function completedPeriod(cadence: AiUsageExportCadence, now: number) {
  const date = new Date(now);
  const day = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  const weekStart = day - ((date.getUTCDay() + 6) % 7) * UTC_DAY_MS;
  const monthStart = Date.UTC(date.getUTCFullYear(), date.getUTCMonth());
  const from = cadence === 'weekly' ? weekStart - 7 * UTC_DAY_MS : Date.UTC(date.getUTCFullYear(), date.getUTCMonth() - 1);
  const until = cadence === 'weekly' ? weekStart : monthStart;
  return { from: new Date(from).toISOString().slice(0, 10), until: new Date(until).toISOString().slice(0, 10) };
}

export type AiUsageExportCommit = {
  userId: string; scheduleVersion: string; databaseId: string; now: number;
  report: { window: Pick<AiAdminUsageReport, 'from' | 'until'>; csv: string } | null;
};

/** The writer rechecks policy, ownership, scope, retention and period before replacing the only saved file. */
export function commitAiUsageExport(db: NewsroomDatabase, work: AiUsageExportCommit) {
  return db.transaction(() => {
    if (!lockSavedAiUsageReportPolicy(db)) return false;
    const schedule = parseSchedule(db.lockMeta(scheduleKey(work.userId)));
    if (!schedule || schedule.version !== work.scheduleVersion || schedule.databaseId !== work.databaseId ||
        db.getMeta('db_id') !== work.databaseId) return false;
    const scope = scheduledAuthority(db, schedule);
    if (!scope) {
      clearSchedule(db, schedule.userId);
      return false;
    }
    if (!work.report) return false;
    const { from, until } = completedPeriod(schedule.cadence, work.now);
    if (work.report.window.from !== from || work.report.window.until !== until ||
        (schedule.lastReport && schedule.lastReport.until >= until) ||
        (scope.retentionFloor !== null && Date.parse(from) < scope.retentionFloor)) return false;
    schedule.lastReport = { from, until, generatedAt: new Date(work.now).toISOString() };
    db.setMeta(scheduleKey(schedule.userId), JSON.stringify(schedule));
    // The first day remains reportable while it equals the coverage floor.
    const expiresAt = new Date(Date.parse(from) + UTC_DAY_MS).toISOString();
    db.setMeta(reportKey(schedule.userId), JSON.stringify({ csv: work.report.csv, expiresAt }));
    return true;
  });
}

export async function runAiUsageExportSchedules(db: NewsroomDatabase, now = Date.now(), enabled = () => true) {
  let completed = 0;
  const schedules = db.listMetadataWithPrefix(schedulePrefix);
  for (const { key, value } of schedules) {
    if (!enabled()) break;
    const schedule = parseSchedule(value);
    if (!schedule || key !== scheduleKey(schedule.userId) || schedule.databaseId !== db.getMeta('db_id')) continue;
    const authorize = () => db.transaction(() => scheduledAuthority(db, schedule));
    const commit = async (report: AiUsageExportCommit['report']) => {
      if (!enabled()) return false;
      const input = { userId: schedule.userId, scheduleVersion: schedule.version, databaseId: schedule.databaseId, now, report };
      return db.engine === 'postgresql'
        ? (await db.dispatchBusiness({ job: 'aiUsageExport', input })).result === true
        : commitAiUsageExport(db, input);
    };
    if (!authorize()) {
      await commit(null);
      continue;
    }
    const period = completedPeriod(schedule.cadence, now);
    if (schedule.lastReport && schedule.lastReport.until >= period.until) continue;
    const window = aiUsageWindow(period.from, period.until);
    if (!window) continue;
    const report = await readReport(db, period, window, authorize);
    if (report.kind === 'forbidden') await commit(null);
    if (report.kind === 'complete' && await commit({ window: period, csv: aiAdminUsageCsv(report.data) })) completed++;
  }
  return completed;
}
