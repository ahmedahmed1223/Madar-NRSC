import { estimateAiUsageCost, type AiTokenTariff } from './aiUsagePricing';
import { aiUsageRequestScope, type AiUsageAttempt, canonicalAiUsageAttempt } from './aiUsageRollup';

type AttemptIdentity = Pick<AiUsageAttempt,
  'requestId' | 'attemptId' | 'actorId' | 'stationId' | 'departmentId' | 'provider' | 'modelId'> & { databaseId: string };
/** Supplied by a trusted writer from a live actor and the exact attempt. */
export type AiAttemptAdmission = AttemptIdentity & { active: boolean; pricing?: AiTokenTariff };
type FactCandidate = AiUsageAttempt & { databaseId: string };
type Outcome = { kind: 'unavailable' | 'recorded' | 'duplicate' | 'conflict' };

export interface AiAttemptSql {
  /** Read and hold the canonical database identity stable until this transaction ends. */
  pinDatabaseId(): Promise<string | null>;
  query(sql: string, args?: readonly unknown[]): Promise<Record<string, unknown>[]>;
}

export interface AiAttemptDatabase {
  /** A leased connection, rollback on rejection, and no automatic replay on uncertain commit. */
  transaction<T>(work: (tx: AiAttemptSql) => Promise<T>): Promise<T>;
}

const unavailable = { kind: 'unavailable' } as const;
const conflict = { kind: 'conflict' } as const;
const databaseIdPattern = /^[A-Za-z0-9_.:-]{1,160}$/;
const identityFields = ['requestId', 'attemptId', 'actorId', 'stationId', 'departmentId', 'provider', 'modelId'] as const;

/**
 * Record a terminal fact atomically. The live Copilot first reserves a fact and
 * uses the database's one-time settlement operation. This entry point handles
 * sources that already have a terminal fact. Identities must be app-generated.
 */
export async function recordAiUsageAttempt(
  store: AiAttemptDatabase,
  admission: AiAttemptAdmission | undefined,
  candidate: FactCandidate,
): Promise<Outcome> {
  const databaseId = admission?.databaseId;
  if (!admission || admission.active !== true || !candidate ||
      typeof databaseId !== 'string' || !databaseIdPattern.test(databaseId) || databaseId !== candidate.databaseId ||
      identityFields.some(field => admission[field] !== candidate[field])) return unavailable;
  const row = canonicalAiUsageAttempt(candidate);
  if (!row) return unavailable;
  const scope = aiUsageRequestScope(row);
  const fact = { ...row, cost: estimateAiUsageCost(row, admission.pricing) };
  const text = JSON.stringify(fact); // Whitelisted, canonical fields only; money stays text.
  try {
    return await store.transaction(async tx => {
      if (await tx.pinDatabaseId() !== databaseId) throw unavailable;
      await tx.query('INSERT INTO ai_usage_request_scopes (request_id, scope) VALUES (?, ?) ON CONFLICT (request_id) DO NOTHING RETURNING request_id', [row.requestId, scope]);
      const [request] = await tx.query('SELECT scope FROM ai_usage_request_scopes WHERE request_id = ?', [row.requestId]);
      if (request?.scope !== scope) throw unavailable;
      const inserted = await tx.query(
        'INSERT INTO ai_usage_attempt_facts (attempt_id, request_id, fact, occurred_at) VALUES (?, ?, ?, ?) ON CONFLICT (attempt_id) DO NOTHING RETURNING attempt_id',
        [row.attemptId, row.requestId, text, row.at],
      );
      if (inserted[0]?.attempt_id === row.attemptId) return { kind: 'recorded' };
      const [previous] = await tx.query('SELECT request_id, fact FROM ai_usage_attempt_facts WHERE attempt_id = ?', [row.attemptId]);
      // A different request binding is deliberately indistinguishable from a denied request.
      if (previous?.request_id !== row.requestId) throw unavailable;
      if (previous.fact !== text) throw conflict;
      return { kind: 'duplicate' };
    });
  } catch (error) {
    // The store rolls back ordinary failures or conflicts. A connection failure at COMMIT may
    // be indeterminate: unavailable is never evidence that the attempt did not commit or cost zero.
    return error === conflict ? conflict : unavailable;
  }
}
