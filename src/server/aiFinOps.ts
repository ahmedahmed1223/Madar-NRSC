import { createHash } from 'node:crypto';
import type { AiBudgetAlert, AiBudgetForecast, AiFinOpsDashboard, AiFinOpsPolicy } from '../shared/aiFinOps';
import { buildAuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { readAiMonetaryBudget, type AiMonetaryBudgets } from './aiMonetaryBudget';
import { formatAiMoney, parseAiMoney } from './aiUsageMoney';
import { writeNotification } from './notifications';

const hour = 3_600_000;
export const AI_BUDGET_NOTIFICATION_RECEIPT_PREFIX = 'ai_budget_notification_receipt_v1:';
type Budget = ReturnType<typeof readAiMonetaryBudget>['budgets'][number];
type FinOpsStore = Pick<NewsroomDatabase, 'getMeta' | 'getAiUsageRetentionFloor' | 'readAiUsageUsdTotals' | 'dbId'>;

function monthlyUsage(db: FinOpsStore, target: string | undefined, now: number, floor: number | null = null) {
  if (!target) return;
  const month = new Date(now);
  const from = Date.UTC(month.getUTCFullYear(), month.getUTCMonth(), 1);
  const resetsAt = new Date(Date.UTC(month.getUTCFullYear(), month.getUTCMonth() + 1, 1)).toISOString();
  const totals = db.readAiUsageUsdTotals(from, now);
  return { target, known: formatAiMoney(totals.known), unknown: totals.unknown, resetsAt,
    incomplete: totals.incomplete || (floor !== null && floor > from) };
}

function forecast(budget: Budget, now: number): AiBudgetForecast {
  const { currency, period, resetsAt: to, coverage } = budget;
  const window = { currency, period, to };
  if (budget.blocked) return { ...window, status: 'unverified' };
  if (parseAiMoney(budget.held)! + parseAiMoney(budget.unresolved)! > 0n) return { ...window, status: 'unresolved-cost' };
  const elapsed = coverage ? now - coverage.openedAt : 0;
  if (!coverage || coverage.settlements < 3 || elapsed < (period === 'daily' ? 6 : 72) * hour)
    return { ...window, status: 'insufficient-history' };
  const remaining = Date.parse(to) - now;
  const duration = BigInt(elapsed);
  const spent = parseAiMoney(budget.spent)!;
  const projected = spent + (spent * BigInt(remaining) + duration - 1n) / duration;
  return { ...window, status: 'estimated', amount: formatAiMoney(projected), basis: 'recorded-capped-attempts',
    from: new Date(coverage.openedAt).toISOString(), knownAttempts: coverage.settlements };
}

function budgetAlerts(databaseId: string, policy: AiFinOpsPolicy, budgets: readonly Budget[],
  estimate?: AiFinOpsDashboard['monthlyEstimate']): AiBudgetAlert[] {
  const alerts: AiBudgetAlert[] = budgets.flatMap(budget => {
    const { currency, period, resetsAt } = budget;
    // A generated peak outside the single-amount range exceeds every valid positive limit.
    const used = parseAiMoney(budget.peakUsed);
    const limit = parseAiMoney(budget.limit)!;
    return policy.alertThresholds.filter(threshold =>
      limit === 0n ? threshold === 100 : used === null || used * 100n >= limit * BigInt(threshold))
      .map(threshold => ({
        id: createHash('sha256').update(JSON.stringify([databaseId, currency, period, resetsAt, threshold])).digest('hex'),
        currency, period, threshold, resetsAt, used: budget.peakUsed,
      }));
  });
  if (!estimate) return alerts;
  const { known, target, resetsAt } = estimate;
  const used = parseAiMoney(known);
  const limit = parseAiMoney(target)!;
  const sameLimit = budgets.some(budget => budget.currency === 'USD' && budget.period === 'monthly' &&
    parseAiMoney(budget.limit) === limit);
  for (const threshold of new Set([...policy.alertThresholds, 100])) {
    if (used !== null && used * 100n < limit * BigInt(threshold)) continue;
    // Equal monthly targets share the existing hard-limit receipt even if reservations triggered it first.
    const key = [databaseId, 'USD', 'monthly', resetsAt, threshold];
    const id = createHash('sha256').update(JSON.stringify(sameLimit ? key : [...key, 'monthly-estimate'])).digest('hex');
    if (!alerts.some(alert => alert.id === id)) alerts.push({
      id, source: 'monthly-estimate', currency: 'USD', period: 'monthly', threshold, resetsAt, used: known,
    });
  }
  return alerts;
}

/** The admin dashboard projects only Madar's recorded budget, never provider credit. */
export function readAiFinOps(db: FinOpsStore, policy: AiFinOpsPolicy,
  limits: AiMonetaryBudgets, defaultRetentionDays: number, now = Date.now(),
): AiFinOpsDashboard {
  const ledger = readAiMonetaryBudget(db, limits, now);
  const floor = db.getAiUsageRetentionFloor();
  const monthlyEstimate = monthlyUsage(db, policy.monthlyEstimateUsd, now, floor);
  return {
    ...(monthlyEstimate && { monthlyEstimate }),
    retentionDays: policy.retentionDays ?? defaultRetentionDays,
    retentionFloor: floor === null ? null : new Date(floor).toISOString(),
    spendStatus: ledger.status,
    alerts: budgetAlerts(db.dbId, policy, ledger.budgets, monthlyEstimate),
    forecasts: ledger.budgets.map(budget => forecast(budget, now)),
  };
}

/** Run under the canonical write lock, with the latest saved policy held through delivery. */
export function writeAiBudgetNotifications(db: NewsroomDatabase, policy: AiFinOpsPolicy, limits: AiMonetaryBudgets, now: number) {
  if (!policy.alertThresholds.length && !policy.monthlyEstimateUsd) return 0;
  const estimate = monthlyUsage(db, policy.monthlyEstimateUsd, now);
  const alerts = budgetAlerts(db.dbId, policy, readAiMonetaryBudget(db, limits, now).budgets, estimate);
  if (!alerts.length) return 0;
  const admins = db.listCollection('users').map(row => row.d).filter(user =>
    (user.role === 'ADMIN' || user.role === 'SUPER_ADMIN') && user.isActive !== false && !user.deletedAt &&
    !db.getCredentials(user.id)?.mustChangePassword && buildAuthContext(db, user, '').can('system.settings'));
  let sent = 0;
  const createdAt = new Date(now).toISOString();
  for (const alert of alerts) {
    for (const admin of admins) {
      const id = 'ai_budget_alert_' + createHash('sha256').update(JSON.stringify([alert.id, admin.id])).digest('hex');
      const receipt = AI_BUDGET_NOTIFICATION_RECEIPT_PREFIX + id;
      if (db.getMeta(receipt) !== null || db.getRow('notifications', id, true)) continue;
      writeNotification(db, {
        userId: admin.id,
        category: 'system',
        type: 'AI_BUDGET_ALERT',
        title: alert.source ? 'تنبيه الإنفاق التقديري الشهري للذكاء الاصطناعي' : 'تنبيه ميزانية الذكاء الاصطناعي',
        message: alert.source
          ? `بلغت التكلفة المسجّلة ${alert.threshold.toLocaleString('ar')}٪ من التقدير الشهري. هذا التنبيه لا يوقف الخدمة.`
          : 'بلغ الاستخدام المسجّل أحد حدود التنبيه. راجع إعدادات خدمة الذكاء الاصطناعي.',
        linkUrl: '/settings/ai',
        inAppOnly: true,
      }, { id, createdAt });
      db.setMeta(receipt, JSON.stringify({ expiresAt: alert.resetsAt }));
      sent++;
    }
  }
  return sent;
}
