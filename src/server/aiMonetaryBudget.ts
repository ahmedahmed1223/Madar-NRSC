import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { NewsroomDatabase } from './db';
import { formatAiMoney, parseAiMoney } from './aiUsageMoney';
import type { AiAttemptCostCeiling } from './aiUsagePricing';
import type { AiUsageAttempt } from './aiUsageRollup';

export type AiMonetaryBudgets = Readonly<Record<string, Readonly<{ daily?: string; monthly?: string }> | undefined>>;

export const AI_MONETARY_LEDGER_KEY = 'ai_monetary_budget_v1';
const periods = ['daily', 'monthly'] as const;
type Period = (typeof periods)[number];
const currencyCode = /^[A-Z]{3}$/;
const breachKey = (pin: AiAttemptCostCeiling) => 'ai_monetary_tariff_breach_v1:' + createHash('sha256')
  .update(JSON.stringify([pin.provider, pin.modelId, pin.priceRef, pin.pricedAt])).digest('hex');
const amount = z.string().refine(value => parseAiMoney(value) !== null);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
});
const coverage = z.strictObject({
  openedAt: z.int().min(0).max(8_640_000_000_000_000), settlements: z.int().min(0),
});
const balanceSchema = z.strictObject({ held: amount, spent: amount, unresolved: amount, coverage: coverage.optional(),
  peakUnits: z.string().regex(/^(0|[1-9][0-9]{0,30})$/).optional(),
});
const windowSchema = z.strictObject({ blocked: z.boolean(), currencies: z.record(z.string().regex(currencyCode), balanceSchema) });
const ledgerSchema = z.strictObject({ day, daily: windowSchema, monthly: windowSchema });
type Balance = z.infer<typeof balanceSchema>;
type Window = z.infer<typeof windowSchema>;
type Ledger = z.infer<typeof ledgerSchema>;
type Store = Pick<NewsroomDatabase, 'getMeta' | 'lockMeta' | 'setMeta'>;
type Pin = AiAttemptCostCeiling & { at: number };

export class AiMonetaryLimitError extends Error {
  constructor(readonly reason: 'unverified-cost' | 'monetary-exhausted', readonly retryAt?: string) {
    super(reason);
  }
}

export function isAiCostCeilingBlocked(store: Pick<Store, 'getMeta'>, ceiling: AiAttemptCostCeiling) {
  return store.getMeta(breachKey(ceiling)) !== null;
}

export function hasAiMonetaryBudgets(policy: AiMonetaryBudgets | undefined) {
  return Object.values(policy ?? {}).some(window => window?.daily !== undefined || window?.monthly !== undefined);
}

const emptyBalance = (): Balance => ({ held: '0', spent: '0', unresolved: '0' });
const emptyWindow = (): Window => ({ blocked: false, currencies: {} });
const emptyLedger = (today: string): Ledger => ({ day: today, daily: emptyWindow(), monthly: emptyWindow() });
const toDay = (at: number) => new Date(at).toISOString().slice(0, 10);
const total = (value: Balance) => parseAiMoney(value.held)! + parseAiMoney(value.spent)! + parseAiMoney(value.unresolved)!;
function peakUsed(value: Balance) {
  const current = total(value);
  const peak = BigInt(value.peakUnits ?? '0');
  return peak > current ? peak : current;
}

function currentWindows(ledger: Ledger, today: string): Ledger {
  if (ledger.day > today) throw new Error('Monetary ledger date is ahead of the server clock');
  return {
    day: today,
    daily: ledger.day === today ? ledger.daily : emptyWindow(),
    monthly: ledger.day.slice(0, 7) === today.slice(0, 7) ? ledger.monthly : emptyWindow(),
  };
}

function resetAt(today: string, period: Period) {
  const date = new Date(period === 'daily' ? today : today.slice(0, 7) + '-01');
  if (period === 'daily') date.setUTCDate(date.getUTCDate() + 1);
  else date.setUTCMonth(date.getUTCMonth() + 1);
  return date.toISOString();
}

function limitUnits(value: string) {
  const units = parseAiMoney(value);
  if (units === null) throw new Error('Invalid monetary budget');
  return units;
}

/** Read in the same units and UTC windows used by admission. */
export function readAiMonetaryBudget(store: Pick<Store, 'getMeta'>, policy: AiMonetaryBudgets, now = Date.now()) {
  try {
    const today = toDay(now);
    const raw = store.getMeta(AI_MONETARY_LEDGER_KEY);
    const ledger = raw === null ? emptyLedger(today) : currentWindows(ledgerSchema.parse(JSON.parse(raw)), today);
    const budgets = Object.entries(policy).sort(([a], [b]) => a.localeCompare(b)).flatMap(([currency, limits]) => {
      if (!currencyCode.test(currency)) throw new Error('Invalid monetary currency');
      return periods.flatMap(period => {
        const configured = limits?.[period];
        if (configured === undefined) return [];
        const balance = ledger[period].currencies[currency] ?? emptyBalance();
        const remaining = limitUnits(configured) - total(balance);
        return [{
          held: balance.held, spent: balance.spent, unresolved: balance.unresolved, coverage: balance.coverage,
          currency, period, limit: configured, peakUsed: formatAiMoney(peakUsed(balance)),
          remaining: formatAiMoney(ledger[period].blocked || remaining <= 0n ? 0n : remaining),
          resetsAt: resetAt(today, period), blocked: ledger[period].blocked,
        }];
      });
    });
    return { status: 'available', budgets } as const;
  } catch {
    return { status: 'unverified', budgets: [] } as const;
  }
}

/** Called inside the same transaction as request quota, receipt and usage fact. */
export function reserveAiMonetaryBudget(store: Store, policy: AiMonetaryBudgets, pin: Pin, now = Date.now()) {
  const today = toDay(now);
  const ceiling = parseAiMoney(pin.maximum);
  if (toDay(pin.at) !== today || !currencyCode.test(pin.currency) || ceiling === null || ceiling === 0n ||
      Object.keys(policy).some(currency => !currencyCode.test(currency))) throw new AiMonetaryLimitError('unverified-cost');
  const limits = policy[pin.currency];
  if (hasAiMonetaryBudgets(policy) && !hasAiMonetaryBudgets({ [pin.currency]: limits }))
    throw new AiMonetaryLimitError('unverified-cost');

  const raw = store.lockMeta(AI_MONETARY_LEDGER_KEY, JSON.stringify(emptyLedger(today)));
  if (raw === null) throw new Error('Monetary ledger is unavailable');
  const ledger = currentWindows(ledgerSchema.parse(JSON.parse(raw)), today);
  if (isAiCostCeilingBlocked(store, pin)) throw new AiMonetaryLimitError('unverified-cost');
  let retryAt: string | undefined;
  for (const period of periods) {
    const limit = limits?.[period];
    const window = ledger[period];
    if (window.blocked) throw new AiMonetaryLimitError('unverified-cost');
    const previous = window.currencies[pin.currency] ?? emptyBalance();
    if (limit !== undefined && total(previous) + ceiling > limitUnits(limit)) retryAt = resetAt(today, period);
    const previousCoverage = previous.coverage ?? (total(previous) === 0n ? { openedAt: pin.at, settlements: 0 } : undefined);
    const balance = { ...previous, held: formatAiMoney(parseAiMoney(previous.held)! + ceiling),
      ...(previousCoverage ? { coverage: previousCoverage } : {}),
    };
    balance.peakUnits = String(peakUsed(balance));
    window.currencies[pin.currency] = balance;
  }
  if (retryAt) throw new AiMonetaryLimitError('monetary-exhausted', retryAt);
  store.setMeta(AI_MONETARY_LEDGER_KEY, JSON.stringify(ledgerSchema.parse(ledger)));
}

/** Recheck the original hold under the same database lock as dispatch and settlement. */
export function canDispatchAiMonetaryReservation(store: Pick<Store, 'getMeta' | 'lockMeta'>, pin: Pin, now: number) {
  const today = toDay(now);
  const ceiling = parseAiMoney(pin.maximum);
  if (toDay(pin.at) !== today || ceiling === null || ceiling === 0n) return false;
  try {
    const raw = store.lockMeta(AI_MONETARY_LEDGER_KEY);
    if (raw === null || isAiCostCeilingBlocked(store, pin)) return false;
    const ledger = ledgerSchema.parse(JSON.parse(raw));
    return ledger.day === today && periods.every(period => {
      const window = ledger[period];
      const held = parseAiMoney(window.currencies[pin.currency]?.held);
      return !window.blocked && held !== null && held >= ceiling;
    });
  } catch {
    return false;
  }
}

/** Called only on a successful terminal compare-and-set of the paired usage fact. */
export function settleAiMonetaryBudget(store: Store, pin: Pin, cost: AiUsageAttempt['cost']) {
  const day = toDay(pin.at);
  const raw = store.lockMeta(AI_MONETARY_LEDGER_KEY);
  if (raw === null) throw new Error('Monetary ledger is unavailable');
  const ledger = ledgerSchema.parse(JSON.parse(raw));
  if (ledger.day < day) throw new Error('Monetary ledger is behind the recorded attempt');
  const ceiling = limitUnits(pin.maximum);
  const spent = cost.kind === 'unknown' || cost.currency !== pin.currency ? null : limitUnits(cost.amount);
  const breached = cost.kind !== 'unknown' && (spent === null || spent > ceiling);
  for (const period of periods) {
    const applies = period === 'daily' ? day === ledger.day : day.slice(0, 7) === ledger.day.slice(0, 7);
    if (!applies) continue;
    const window = ledger[period];
    const balance = window.currencies[pin.currency];
    if (!balance || parseAiMoney(balance.held)! < ceiling) throw new Error('Monetary reservation is missing');
    balance.peakUnits = String(peakUsed(balance));
    balance.held = formatAiMoney(parseAiMoney(balance.held)! - ceiling);
    if (spent === null) {
      balance.unresolved = formatAiMoney(parseAiMoney(balance.unresolved)! + ceiling);
    } else {
      balance.spent = formatAiMoney(parseAiMoney(balance.spent)! + spent);
      if (balance.coverage) balance.coverage.settlements++;
    }
    if (cost.kind !== 'unknown' && cost.currency !== pin.currency) {
      const native = window.currencies[cost.currency] ?? emptyBalance();
      native.spent = formatAiMoney(parseAiMoney(native.spent)! + limitUnits(cost.amount));
      native.peakUnits = String(peakUsed(native));
      window.currencies[cost.currency] = native;
    }
    balance.peakUnits = String(peakUsed(balance));
    window.blocked ||= breached;
  }
  store.setMeta(AI_MONETARY_LEDGER_KEY, JSON.stringify(ledgerSchema.parse(ledger)));
  if (breached) store.setMeta(breachKey(pin), '1');
  return breached;
}
