import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { IntegrationHealth } from '../shared/adminOverview';
import { storageOf, type CopyTarget } from '../shared/storage';
import type { NewsroomDatabase } from './db';
import { logger } from './logger';

// Record outcomes, never probe a provider from a dashboard. Scope by configured target and
// operation so successful folder listings cannot hide repeated write failures.
const prefix = 'integration.outcome:';
const hash = (values: unknown[]) => createHash('sha256').update(JSON.stringify(values)).digest('hex');
const record = z.object({
  binding: z.string().length(64),
  lastSuccessAt: z.iso.datetime().optional(),
  lastFailureAt: z.iso.datetime().optional(),
  lastFailureCode: z.number().int().min(400).max(599).optional(),
  failures: z.number().int().nonnegative(),
});

export function observedTarget(kind: IntegrationHealth['kind'], id: string, ...identity: unknown[]) {
  return { kind, key: prefix + hash([kind, id]), binding: hash(identity) };
}
type Target = ReturnType<typeof observedTarget>;
export function cloudTarget(db: NewsroomDatabase, target: CopyTarget) {
  const settings = storageOf(db.getRow('settings', 'singleton')?.d);
  return observedTarget('write', 'service:' + target, settings[target]);
}

function prior(target: Target, raw?: string | null): z.infer<typeof record> {
  if (raw) {
    try {
      const value = record.safeParse(JSON.parse(raw));
      if (value.success && value.data.binding === target.binding) return value.data;
    } catch { /* Discard malformed or obsolete telemetry. */ }
  }
  return { binding: target.binding, failures: 0 };
}

export function recordOutcome(db: NewsroomDatabase, target: Target, ok: boolean, httpStatus?: number, now = Date.now()) {
  try {
    return db.transaction(() => {
      const previous = prior(target, db.lockMeta(target.key, ''));
      const at = new Date(now).toISOString();
      const next = ok ? { ...previous, lastSuccessAt: at, failures: 0 }
        : { ...previous, lastFailureAt: at, failures: previous.failures + 1,
          lastFailureCode: httpStatus && Number.isInteger(httpStatus) && httpStatus >= 400 && httpStatus < 600 ? httpStatus : undefined };
      db.setMeta(target.key, JSON.stringify(next));
      return next;
    });
  } catch {
    // A monitoring failure must not cause a completed upload to be retried.
    logger.warn('Could not persist integration outcome', { kind: target.kind });
  }
}

export async function observeStorage<T>(db: NewsroomDatabase | undefined, target: Target, work: () => Promise<T>): Promise<T> {
  try {
    const result = await work();
    if (db) recordOutcome(db, target, true);
    return result;
  } catch (error) {
    const status = (error as { status?: number })?.status;
    if (db) recordOutcome(db, target, false, status);
    throw error;
  }
}

export function healthSnapshot(db: NewsroomDatabase) {
  const values = new Map(db.listMetadataWithPrefix(prefix).map(row => [row.key, row.value]));
  return (target: Target, label: string): IntegrationHealth => {
    const { binding: _binding, ...outcome } = prior(target, values.get(target.key));
    return { ...outcome, kind: target.kind, label: safeHealthLabel(label) };
  };
}

export function safeHealthLabel(label: string) {
  return /[:/?#@=&\\]|(?:token|secret|password|bearer|api[_ -]?key)|[a-zA-Z0-9_-]{28,}/i.test(label)
    ? 'اسم محجوب' : label.slice(0, 120);
}
