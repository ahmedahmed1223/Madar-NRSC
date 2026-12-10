import { z } from 'zod';
import type { NewsroomDatabase } from './db';

const key = 'ai_gateway_one_attempt_quota_v1';
const capacity = 2048;
const id = z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).refine(value => {
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && new Date(timestamp).toISOString().slice(0, 10) === value;
});
const pinSchema = z.strictObject({
  databaseId: id,
  actorId: id,
  stationId: id.nullable(),
  departmentId: id.nullable(),
  feature: z.enum(['newsroom', 'programmes']),
  requestId: id,
  attemptId: id,
  utcDay: day,
});
export type GatewayAttemptPin = z.infer<typeof pinSchema>;

const ledgerSchema = z.strictObject({ day, receipts: z.array(pinSchema).max(capacity) }).refine(ledger =>
  ledger.receipts.every(receipt => receipt.utcDay === ledger.day) &&
  new Set(ledger.receipts.map(receipt => receipt.requestId)).size === ledger.receipts.length &&
  new Set(ledger.receipts.map(receipt => receipt.attemptId)).size === ledger.receipts.length);
type Store = Pick<NewsroomDatabase, 'lockMeta' | 'setMeta' | 'transaction'>;
type QuotaDecision = { kind: 'recorded' | 'duplicate' | 'conflict' | 'budget-exhausted' | 'unavailable' };
type AuthorizedQuota = { pin: GatewayAttemptPin; dailyLimit: number };
const unavailable = { kind: 'unavailable' } as const;

/**
 * Detached daily request-count receipt only, not a provider permit, monetary
 * reservation, or metering record. The caller must issue the pin once from
 * current server scope, reauthorize it in the transaction, and not regenerate a
 * failed/expired pin with a new day. A duplicate receipt must never send again.
 * No route currently uses this store. An unavailable result may hide a commit.
 */
export function reserveGatewayAttempt(
  store: Store,
  input: GatewayAttemptPin,
  reauthorize: (pin: GatewayAttemptPin) => AuthorizedQuota | undefined,
  now: number,
): QuotaDecision {
  const parsed = pinSchema.safeParse(input);
  if (!parsed.success || !Number.isSafeInteger(now) || now < 0 || now > 8_640_000_000_000_000) return unavailable;
  const pin = Object.freeze(parsed.data);
  const today = new Date(now).toISOString().slice(0, 10);
  if (pin.utcDay !== today) return unavailable;
  const pinText = JSON.stringify(pin);
  try {
    return store.transaction<QuotaDecision>(() => {
      const grant = reauthorize(pin);
      const proven = pinSchema.safeParse(grant?.pin);
      if (!grant || !proven.success || JSON.stringify(proven.data) !== pinText ||
          !Number.isSafeInteger(grant.dailyLimit) || grant.dailyLimit < 0) return unavailable;
      if (store.lockMeta('db_id') !== pin.databaseId) return unavailable;
      if (grant.dailyLimit === 0) return { kind: 'budget-exhausted' };
      const raw = store.lockMeta(key, JSON.stringify({ day: today, receipts: [] }));
      const ledger = raw === null ? null : ledgerSchema.safeParse(JSON.parse(raw));
      if (!ledger?.success || ledger.data.day > today ||
          ledger.data.receipts.some(receipt => receipt.databaseId !== pin.databaseId)) return unavailable;
      const receipts = ledger.data.day === today ? ledger.data.receipts : [];
      const prior = receipts.find(row => row.requestId === pin.requestId || row.attemptId === pin.attemptId);
      if (prior) {
        if (prior.actorId !== pin.actorId || prior.stationId !== pin.stationId || prior.departmentId !== pin.departmentId) return unavailable;
        return { kind: JSON.stringify(prior) === pinText ? 'duplicate' : 'conflict' };
      }
      const used = receipts.filter(row => row.actorId === pin.actorId).length;
      if (used >= grant.dailyLimit) return { kind: 'budget-exhausted' };
      if (receipts.length >= capacity) return unavailable;
      store.setMeta(key, JSON.stringify({ day: today, receipts: [...receipts, pin] }));
      return { kind: 'recorded' };
    });
  } catch {
    return unavailable;
  }
}
