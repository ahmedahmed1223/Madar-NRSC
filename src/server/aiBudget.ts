import { createHash } from 'node:crypto';
import { type AiRequestScope, personalAiPoints, reserveScopedRequests, scopedRequestCounts, stationQuotaNotices } from './aiScopedRequestLimits';
import type { AiStationQuotaNotice } from '../shared/aiStationQuotaNotice';
import { AiMonetaryLimitError, hasAiMonetaryBudgets, type AiMonetaryBudgets } from './aiMonetaryBudget';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

type Store = Pick<NewsroomDatabase, 'getMeta' | 'setMeta' | 'transaction'> & Partial<Pick<NewsroomDatabase, 'lockMeta'>>;
type BudgetStatus = {
  limit: number;
  remaining: number;
  resetsAt: string;
  blocked?: 'unverified-ledger' | 'unverified-cost';
  stationNotices?: AiStationQuotaNotice[];
};
type Reservation = {
  allowed: boolean;
  budget: BudgetStatus;
  denial?: 'access-changed' | 'request-expired' | 'request-repeated' | 'scope-exhausted' | 'monetary-exhausted' | 'points-exhausted';
  retryAt?: string;
};
type ReservationOptions = {
  now?: number;
  reauthorize?: () => string | undefined;
  requestKey?: string;
  scope?: AiRequestScope;
  recordAdmission?: () => void;
  reserveMonetary?: () => void;
  noticeStation?: string;
};
const DAY_MS = 86_400_000;
const CLOCK_SKEW_MS = 60_000;
const LEDGER_KEY = 'ai_daily_request_budget';
export const AI_COPILOT_REQUEST_PREFIX = 'ai_copilot_request:';
export const isCopilotRequestKey = (key: string): boolean =>
  /^\d{13}\.[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(key);
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validDay = (date: unknown): date is string => {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = Date.parse(date);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date;
};
const validCount = (count: unknown): count is number =>
  typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;

/** Count upstream attempts once, across sessions and restarts. Keep the current UTC day and month. */
export function createAiBudget(store: Store, config: Omit<AppConfig['aiUsage'], 'pointLimits'> & {
  pointLimits?: AppConfig['aiUsage']['pointLimits']; monetaryBudgets?: AiMonetaryBudgets;
},
  hasTrustedCostBound = false,
) {
  const requiresMonetaryAdmission = config.requireKnownAttemptCost || hasAiMonetaryBudgets(config.monetaryBudgets);
  const bounds = (roleCode: string, now: number) => {
    const day = new Date(now).toISOString().slice(0, 10);
    const limit = Object.hasOwn(config.roleLimits, roleCode) ? config.roleLimits[roleCode] : config.dailyRequests;
    const resetsAt = new Date(Date.parse(day) + DAY_MS).toISOString();
    return { day, limit, resetsAt };
  };
  const unverified = (limit: number, resetsAt: string): BudgetStatus =>
    ({ limit, remaining: 0, resetsAt, blocked: 'unverified-ledger' });
  const read = (userId: string, roleCode: string, now: number, hold = false):
    { day: string; counts: Record<string, number>; count: number; budget: BudgetStatus;
      scoped: ReturnType<typeof scopedRequestCounts> } => {
    const { day, limit, resetsAt } = bounds(roleCode, now);
    let counts: Record<string, number> = {};
    let scoped = scopedRequestCounts(undefined, false, false);
    try {
      const raw = hold && store.lockMeta
        ? store.lockMeta(LEDGER_KEY, JSON.stringify({ day, counts: {} }))
        : store.getMeta(LEDGER_KEY);
      if (raw != null) {
        const ledger: unknown = JSON.parse(raw);
        if (!isRecord(ledger) || !validDay(ledger.day) || ledger.day > day ||
            !isRecord(ledger.counts) || !Object.values(ledger.counts).every(validCount))
          return { day, counts, count: 0, scoped, budget: unverified(limit, resetsAt) };
        if (ledger.day === day) counts = ledger.counts as Record<string, number>;
        scoped = scopedRequestCounts(ledger.scoped, ledger.day === day, ledger.day.slice(0, 7) === day.slice(0, 7));
      }
    } catch {
      // A missing row starts fresh; an unreadable durable row is not proof of zero prior spend.
      return { day, counts, count: 0, scoped, budget: unverified(limit, resetsAt) };
    }
    const count = Object.hasOwn(counts, userId) ? counts[userId] : 0;
    return { day, counts, count, scoped, budget: { limit, remaining: Math.max(0, limit - count), resetsAt } };
  };

  const withStationNotices = (budget: BudgetStatus, scoped: ReturnType<typeof scopedRequestCounts>, day: string,
    stationId: string | undefined,
  ): BudgetStatus => {
    if (budget.blocked) return budget;
    const stationNotices = stationQuotaNotices(config.scopedRequestLimits, scoped, stationId, day, budget.resetsAt);
    return stationNotices.length ? { ...budget, stationNotices } : budget;
  };

  return {
    points: (userId: string, now = Date.now()) => {
      const { budget, scoped, day } = read(userId, '', now);
      return budget.blocked ? null : personalAiPoints(scoped, userId, day, budget.resetsAt, config.pointLimits);
    },
    status: (userId: string, roleCode: string, now = Date.now(), stationId?: string) => {
      const { budget, scoped, day } = read(userId, roleCode, now);
      if (!budget.blocked && requiresMonetaryAdmission && !hasTrustedCostBound) {
        return { ...budget, remaining: 0, blocked: 'unverified-cost' } as const;
      }
      return withStationNotices(budget, scoped, day, stationId);
    },
    take: (userId: string, roleCode: string, options: ReservationOptions = {}): Reservation => {
      const { now = Date.now(), reauthorize, requestKey, scope, recordAdmission, reserveMonetary, noticeStation } = options;
      let beforeAdmission: BudgetStatus | undefined;
      try {
        return store.transaction(() => {
          const currentRole = reauthorize ? reauthorize() : roleCode;
          if (currentRole === undefined) {
            const { limit, resetsAt } = bounds(roleCode, now);
            return { allowed: false, budget: { limit, remaining: 0, resetsAt }, denial: 'access-changed' };
          }
          const { day, counts, count, budget, scoped } = read(userId, currentRole, now, true);
          if (budget.blocked) return { allowed: false, budget };
          beforeAdmission = budget;
          if (requiresMonetaryAdmission && (!reserveMonetary || !recordAdmission)) {
            throw new AiMonetaryLimitError('unverified-cost');
          }
          if (!scope && (Object.keys(config.scopedRequestLimits).length || config.pointLimits)) {
            return { allowed: false, budget: unverified(budget.limit, budget.resetsAt) };
          }

          let receipt: { key: string; expiresAt: string } | undefined;
          if (requestKey !== undefined) {
            const issuedAt = Number(requestKey.slice(0, 13));
            const expiresAt = issuedAt + DAY_MS;
            if (!isCopilotRequestKey(requestKey) || issuedAt > now + CLOCK_SKEW_MS || expiresAt <= now) {
              return { allowed: false, budget, denial: 'request-expired' };
            }
            const digest = createHash('sha256').update(JSON.stringify([userId, requestKey])).digest('hex');
            const key = AI_COPILOT_REQUEST_PREFIX + digest;
            if (store.getMeta(key) != null) return { allowed: false, budget, denial: 'request-repeated' };
            receipt = { key, expiresAt: new Date(expiresAt).toISOString() };
          }

          if (budget.remaining === 0) return { allowed: false, budget };
          const next = scope && reserveScopedRequests(config.scopedRequestLimits, scoped, scope, userId, currentRole, day, budget.resetsAt, config.pointLimits);
          if (next?.retryAt) return { allowed: false, budget,
            denial: next.pointsExceeded ? 'points-exhausted' : 'scope-exhausted', retryAt: next.retryAt };
          if (requiresMonetaryAdmission) reserveMonetary!();
          const reserved = next ?? scoped;
          store.setMeta(LEDGER_KEY, JSON.stringify({ day, counts: { ...counts, [userId]: count + 1 },
            ...(next || Object.keys(scoped.monthly).length || Object.keys(scoped.daily).length
              ? { scoped: { daily: reserved.daily, monthly: reserved.monthly } } : {}),
          }));
          if (receipt) store.setMeta(receipt.key, JSON.stringify({ expiresAt: receipt.expiresAt }));
          recordAdmission?.();
          return { allowed: true, budget: withStationNotices(
            { ...budget, remaining: budget.remaining - 1 }, reserved, day,
            noticeStation === scope?.stationId ? noticeStation : undefined,
          ) };
        });
      } catch (error) {
        if (error instanceof AiMonetaryLimitError && beforeAdmission) {
          return error.reason === 'monetary-exhausted'
            ? { allowed: false, budget: beforeAdmission, denial: error.reason, retryAt: error.retryAt }
            : { allowed: false, budget: { ...beforeAdmission, remaining: 0, blocked: 'unverified-cost' } };
        }
        // Let storage roll back before denial; a failed acknowledgement does not prove a refund is safe.
        const { limit, resetsAt } = bounds(roleCode, now);
        return { allowed: false, budget: unverified(limit, resetsAt) };
      }
    },
  };
}
