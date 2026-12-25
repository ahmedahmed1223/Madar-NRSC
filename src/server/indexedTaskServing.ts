import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import type { AuthContext } from './auth';
import { logger } from './logger';

const canarySchema = z.object({ userId: z.string().regex(ENTITY_ID_PATTERN),
  dbId: z.string().regex(ENTITY_ID_PATTERN), stationId: z.string().regex(/^[A-Za-z0-9_-]{1,40}$/), expiresAt: z.string() }).strict();
export type IndexedTaskServingConfig = Readonly<{ mode: 'off' | 'eligible' }> |
  Readonly<{ mode: 'canary'; expiresAtMs: number } & z.infer<typeof canarySchema>>;
export function parseIndexedTaskServing(productionPg: boolean, mode?: string, raw?: string, shadow?: string): IndexedTaskServingConfig {
  if (!productionPg || shadow) return { mode: 'off' };
  if (mode === 'eligible') return { mode };
  if (mode === 'canary' && raw && raw.length <= 1024) {
    try {
      const parsed = canarySchema.safeParse(JSON.parse(raw));
      if (parsed.success) {
        const now = Date.now();
        const expiresAtMs = Date.parse(parsed.data.expiresAt);
        if (Number.isFinite(expiresAtMs) && new Date(expiresAtMs).toISOString() === parsed.data.expiresAt &&
            expiresAtMs > now && expiresAtMs - now <= 30 * 60_000) return { mode, ...parsed.data, expiresAtMs };
      }
    } catch { /* Invalid config stays OFF. */ }
  }
  return { mode: 'off' };
}

export type ProductionTaskSearch = Readonly<{
  enabled(): boolean;
  matchesHint(userId: string, databaseId: string): boolean;
  matchesAuth(auth: AuthContext, databaseId: string): boolean;
  readonly generation: number;
}>;

// Local operations kill switch: any existing entry or unexpected filesystem error
// disables the capability for the rest of the process. Remove only before restart.
export function productionTaskSearchStopped(dataDir: string) {
  try { fs.lstatSync(path.join(dataDir, 'indexed-task-search.stop')); return true; }
  catch (error) { return (error as NodeJS.ErrnoException).code !== 'ENOENT'; }
}

export function createProductionTaskSearch(config: IndexedTaskServingConfig, databaseId: string,
  generation: number, current: () => boolean, dataDir: string): ProductionTaskSearch | undefined {
  const remaining = config.mode === 'canary' ? config.expiresAtMs - Date.now() : Infinity;
  if (config.mode === 'off' || (config.mode === 'canary' && (config.dbId !== databaseId || !(remaining > 0 && remaining <= 30 * 60_000))) ||
      productionTaskSearchStopped(dataDir) || !current()) return;
  const monotonicDeadline = performance.now() + remaining;
  let stopped = false;
  const enabled = () => {
    if (!stopped && (!current() || productionTaskSearchStopped(dataDir) ||
      (config.mode === 'canary' && (Date.now() >= config.expiresAtMs || performance.now() >= monotonicDeadline)))) stopped = true;
    return !stopped;
  };
  const matchesHint = (userId: string, dbId: string) => dbId === databaseId &&
    (config.mode !== 'canary' || config.userId === userId) && enabled();
  return Object.freeze({ enabled, generation, matchesHint,
    matchesAuth: (auth: AuthContext, dbId: string) => matchesHint(auth.user.id, dbId) &&
      (config.mode !== 'canary' || config.stationId === auth.user.stationId) });
}

type Outcome = 'nativeServed' | 'nativeUnavailable' | 'canonical';
export function createIndexedTaskSearchMetrics() {
  const counts = { nativeServed: 0, nativeUnavailable: 0, canonical: 0 };
  let total = 0;
  return {
    record(outcome: Outcome) {
      counts[outcome]++;
      if (++total === 1 || total % 100 === 0) logger.info('indexed-task-search-serving', { ...counts });
    },
    snapshot: () => ({ ...counts }),
  };
}
