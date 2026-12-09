import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

type Store = Pick<NewsroomDatabase, 'getMeta' | 'setMeta' | 'transaction'>;
type BudgetStatus = { limit: number; remaining: number; resetsAt: string; blocked?: 'unverified-ledger' };
const DAY_MS = 86_400_000;
const LEDGER_KEY = 'ai_daily_request_budget';
const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value);
const validDay = (date: unknown): date is string => {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return false;
  const parsed = Date.parse(date);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === date;
};
const validCount = (count: unknown): count is number =>
  typeof count === 'number' && Number.isSafeInteger(count) && count >= 0;

/** Count upstream attempts once, across sessions and server restarts. Only today's ledger is kept. */
export function createAiBudget(store: Store, config: AppConfig['aiUsage']) {
  const read = (userId: string, roleCode: string, now: number):
    { day: string; counts: Record<string, number>; count: number; budget: BudgetStatus } => {
    const day = new Date(now).toISOString().slice(0, 10);
    const limit = Object.hasOwn(config.roleLimits, roleCode) ? config.roleLimits[roleCode] : config.dailyRequests;
    const resetsAt = new Date(Date.parse(day) + DAY_MS).toISOString();
    let counts: Record<string, number> = {};
    try {
      const raw = store.getMeta(LEDGER_KEY);
      if (raw != null) {
        const ledger: unknown = JSON.parse(raw);
        if (!isRecord(ledger) || !validDay(ledger.day) || ledger.day > day ||
            !isRecord(ledger.counts) || !Object.values(ledger.counts).every(validCount))
          return { day, counts, count: 0, budget: { limit, remaining: 0, resetsAt, blocked: 'unverified-ledger' } };
        if (ledger.day === day) counts = ledger.counts as Record<string, number>;
      }
    } catch {
      // A missing row starts fresh; an unreadable durable row is not proof of zero prior spend.
      return { day, counts, count: 0, budget: { limit, remaining: 0, resetsAt, blocked: 'unverified-ledger' } };
    }
    const count = Object.hasOwn(counts, userId) ? counts[userId] : 0;
    return { day, counts, count, budget: { limit, remaining: Math.max(0, limit - count), resetsAt } };
  };

  return {
    status: (userId: string, roleCode: string, now = Date.now()) => read(userId, roleCode, now).budget,
    take: (userId: string, roleCode: string, now = Date.now()) => store.transaction(() => {
      const { day, counts, count, budget } = read(userId, roleCode, now);
      if (budget.remaining === 0) return { allowed: false, budget };
      store.setMeta(LEDGER_KEY, JSON.stringify({ day, counts: { ...counts, [userId]: count + 1 } }));
      return { allowed: true, budget: { ...budget, remaining: budget.remaining - 1 } };
    }),
  };
}
