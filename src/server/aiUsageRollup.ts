import { AI_ATTEMPT_OUTCOMES, type AiAttemptClassification, type AiUsageClassifications } from '../shared/aiAdminUsageReport';
import { formatAiMoney, parseAiMoney } from './aiUsageMoney';
import { aiAttemptPoints } from '../shared/aiPoints';

const providers = ['anthropic', 'custom', 'deepseek', 'gemini', 'ollama', 'openai', 'openrouter'] as const;
export type UsageProvider = (typeof providers)[number];
type Outcome = 'success' | 'failure' | 'unknown';
const tokenFields = ['input', 'output', 'total'] as const;
type TokenField = (typeof tokenFields)[number];

type Cost =
  | { kind: 'unknown' }
  | { kind: 'actual'; amount: string; currency: string }
  | { kind: 'estimated'; amount: string; currency: string; priceRef: string; pricedAt: number };

/** Records supplied by the trusted meter, not the request or the legacy request-limit counter. */
export interface AiUsageAttempt {
  attemptId: string;
  requestId: string;
  actorId: string;
  stationId: string | null;
  departmentId: string | null;
  at: number;
  provider: UsageProvider;
  modelId: string;
  feature?: string;
  outcome: Outcome;
  classification?: AiAttemptClassification;
  /** Server-observed completed response duration. Legacy and uncertain attempts omit it. */
  latencyMs?: number;
  usage: Partial<Record<TokenField, number>>;
  cost: Cost;
}

/** Stable binding shared by the immutable recorder and reporting snapshot validation. */
export const aiUsageRequestScope = ({ actorId, stationId, departmentId }: Pick<AiUsageAttempt, 'actorId' | 'stationId' | 'departmentId'>) =>
  JSON.stringify([actorId, stationId, departmentId]);

type Pair = { stationId: string; departmentId: string };
type Catalog = { modelCatalog: Partial<Record<UsageProvider, ReadonlySet<string>>> };
/** Caller must derive this grant using current server authorization, never from report filters. */
export type AiUsageAuthority = Catalog & (
  | { kind: 'personal'; actorId: string }
  | { kind: 'scoped'; pairs: readonly Pair[] }
);

interface ReportFilter {
  from: number;
  until: number;
  stationId?: string;
  departmentId?: string;
  /** Exact canonical ledger ID, used only to narrow a pre-authorized aggregate. */
  actorId?: string;
  provider?: string;
  modelId?: string;
}

const unavailable = { kind: 'unavailable' } as const;
const MAX_RANGE_MS = 31 * 86_400_000;
const MAX_ATTEMPTS = 20_000;
const MAX_PAIRS = 1_000;
const id = /^[A-Za-z0-9_.:-]{1,160}$/;
const modelId = /^[A-Za-z0-9_.:/@-]{1,160}$/;
const currency = /^[A-Z]{3}$/;
const outcomes = ['success', 'failure', 'unknown'] as const;
const validId = (value: unknown): value is string => typeof value === 'string' && id.test(value);
const validModel = (value: unknown): value is string => typeof value === 'string' && modelId.test(value);
const validTime = (value: number) => Number.isSafeInteger(value) && value >= 0 && value <= 8_640_000_000_000_000;
const isProvider = (value: string): value is UsageProvider => providers.some(provider => provider === value);
const pairKey = (station: string, department: string) => JSON.stringify([station, department]);


function reportingScope(authority: AiUsageAuthority) {
  if (authority.kind === 'personal') {
    const actorId = authority.actorId;
    return validId(actorId) ? (row: AiUsageAttempt) => row.actorId === actorId : null;
  }
  if (authority.kind !== 'scoped' || !Array.isArray(authority.pairs) || authority.pairs.length > MAX_PAIRS ||
      authority.pairs.some(pair => !pair || !validId(pair.stationId) || !validId(pair.departmentId))) return null;
  const pairs = new Set(authority.pairs.map(pair => pairKey(pair.stationId, pair.departmentId)));
  return (row: AiUsageAttempt) => Boolean(row.stationId && row.departmentId && pairs.has(pairKey(row.stationId, row.departmentId)));
}

export function canonicalAiUsageAttempt(row: AiUsageAttempt): AiUsageAttempt | null {
  if (!validTime(row.at) || !validId(row.attemptId) || !validId(row.requestId) || !validId(row.actorId) ||
      (row.stationId !== null && !validId(row.stationId)) || (row.departmentId !== null && !validId(row.departmentId)) ||
      !isProvider(row.provider) || !validModel(row.modelId) || (row.feature !== undefined && !validId(row.feature)) ||
      !outcomes.includes(row.outcome) ||
      (row.classification !== undefined && (typeof row.classification !== 'string' ||
        !Object.hasOwn(AI_ATTEMPT_OUTCOMES, row.classification) || AI_ATTEMPT_OUTCOMES[row.classification] !== row.outcome)) ||
      (row.latencyMs !== undefined && (!Number.isSafeInteger(row.latencyMs) || row.latencyMs < 0 || row.outcome === 'unknown')) ||
      !row.usage || typeof row.usage !== 'object' || Array.isArray(row.usage) || !row.cost) return null;
  const usage: AiUsageAttempt['usage'] = {};
  for (const field of tokenFields) {
    const count = row.usage[field];
    if (count === undefined) continue;
    if (!Number.isSafeInteger(count) || count < 0) return null;
    usage[field] = count;
  }
  let cost: Cost;
  if (row.cost.kind === 'unknown') cost = { kind: 'unknown' };
  else {
    if (typeof row.cost.currency !== 'string' || !currency.test(row.cost.currency)) return null;
    const units = parseAiMoney(row.cost.amount);
    if (units === null) return null;
    const basis = { currency: row.cost.currency, amount: formatAiMoney(units) };
    if (row.cost.kind === 'actual') cost = { kind: 'actual', ...basis };
    else if (row.cost.kind === 'estimated' && validId(row.cost.priceRef) && validTime(row.cost.pricedAt) && row.cost.pricedAt <= row.at)
      cost = { kind: 'estimated', ...basis, priceRef: row.cost.priceRef, pricedAt: row.cost.pricedAt };
    else return null;
  }
  if (row.classification !== undefined && row.outcome === 'unknown' && (Object.keys(usage).length || cost.kind !== 'unknown')) return null;
  const { attemptId, requestId, actorId, stationId, departmentId, at, provider, modelId: model, outcome } = row;
  return { attemptId, requestId, actorId, stationId, departmentId, at, provider, modelId: model,
    ...(row.feature === undefined ? {} : { feature: row.feature }), outcome,
    ...(row.classification === undefined ? {} : { classification: row.classification }),
    ...(row.latencyMs === undefined ? {} : { latencyMs: row.latencyMs }), usage, cost };
}

function totals(rows: readonly AiUsageAttempt[]) {
  const requests = new Set<string>();
  const outcomes = { success: 0, failure: 0, unknown: 0 };
  const responseTimes: number[] = [];
  const counts: AiUsageClassifications['counts'] = {
    completed: 0, 'valid-empty': 0, 'rate-limited': 0, 'insufficient-credit': 0, 'upstream-timeout': 0,
    'provider-failure': 0, 'provider-invalid': 0, 'delivery-unknown': 0,
  };
  let classified = 0;
  let points = 0;
  const tokens = { input: { sum: 0n, known: 0 }, output: { sum: 0n, known: 0 }, total: { sum: 0n, known: 0 } };
  type MoneyCell = { units: bigint; attempts: number };
  const currencies = new Map<string, Record<'actual' | 'estimated', MoneyCell>>();
  let unknown = 0;
  for (const row of rows) {
    requests.add(row.requestId);
    points += aiAttemptPoints(row.feature);
    outcomes[row.outcome]++;
    if (row.classification !== undefined) {
      classified++;
      counts[row.classification]++;
    }
    if (row.latencyMs !== undefined) responseTimes.push(row.latencyMs);
    for (const field of tokenFields) {
      const value = row.usage[field];
      if (value === undefined) continue;
      tokens[field].sum += BigInt(value);
      tokens[field].known++;
    }
    if (row.cost.kind === 'unknown') unknown++;
    else {
      const { currency: code, kind, amount } = row.cost;
      const entry = currencies.get(code) ?? { actual: { units: 0n, attempts: 0 }, estimated: { units: 0n, attempts: 0 } };
      entry[kind].units += parseAiMoney(amount)!;
      entry[kind].attempts++;
      currencies.set(code, entry);
    }
  }
  const tokenMetric = ({ sum, known }: { sum: bigint; known: number }) =>
    ({ sum: known ? sum.toString() : null, known, unknown: rows.length - known });
  const costMetric = ({ units, attempts }: MoneyCell) => ({ amount: attempts ? formatAiMoney(units) : null, attempts });
  responseTimes.sort((a, b) => a - b);
  const measured = responseTimes.length;
  const percentile = (percent: number) => measured ? responseTimes[Math.ceil(measured * percent / 100) - 1] : null;
  return {
    requests: requests.size, attempts: rows.length, outcomes, points,
    classifications: { counts, classified, unclassified: rows.length - classified },
    latency: { measured, unmeasured: rows.length - measured, p50Ms: percentile(50), p95Ms: percentile(95) },
    tokens: { input: tokenMetric(tokens.input), output: tokenMetric(tokens.output), total: tokenMetric(tokens.total) },
    cost: { unknown, byCurrency: [...currencies.keys()].sort().map(code => {
      const entry = currencies.get(code)!;
      return { currency: code, actual: costMetric(entry.actual), estimated: costMetric(entry.estimated) };
    }) },
  };
}

/**
 * A trusted reader must supply a complete, bounded
 * snapshot and current server-derived scope. No capture, billing, or permission
 * grants live here. IDs, pricing references and user content never leave the reducer.
 * Dedup key is the app-generated attemptId, not a provider's request ID or a
 * model name. A conflicting duplicate cannot be guessed away. Request counts
 * per provider are not additive when a request had fallback.
 */
export function rollupAiUsage(
  snapshot: { complete: boolean; rows: readonly AiUsageAttempt[] },
  authority: AiUsageAuthority | undefined,
  filter: ReportFilter,
) {
  if (snapshot.complete !== true || !Array.isArray(snapshot.rows) || !authority || !validTime(filter.from) || !validTime(filter.until) ||
      filter.until <= filter.from || filter.until - filter.from > MAX_RANGE_MS ||
      (filter.stationId !== undefined && !validId(filter.stationId)) ||
      (filter.departmentId !== undefined && !validId(filter.departmentId)) ||
      (filter.actorId !== undefined && !validId(filter.actorId)) ||
      (filter.provider !== undefined && !isProvider(filter.provider))) return unavailable;
  if (filter.modelId !== undefined && (!validModel(filter.modelId) || !filter.provider || !isProvider(filter.provider) ||
      !authority.modelCatalog?.[filter.provider]?.has(filter.modelId))) return unavailable;
  const permits = reportingScope(authority);
  if (!permits) return unavailable;
  const attempts = new Map<string, { fingerprint: string; row: AiUsageAttempt }>();
  const requestScopes = new Map<string, string>();
  let examined = 0;
  for (const raw of snapshot.rows) {
    // Never let a row outside the grant poison this report, even through a reused ID.
    if (!raw || !permits(raw)) continue;
    if (!validTime(raw.at)) return unavailable;
    if (raw.at < filter.from || raw.at >= filter.until) continue;
    if (++examined > MAX_ATTEMPTS) return unavailable;
    const row = canonicalAiUsageAttempt(raw);
    if (!row) return unavailable;
    const scope = aiUsageRequestScope(row);
    const previousScope = requestScopes.get(row.requestId);
    if (previousScope !== undefined && previousScope !== scope) return unavailable;
    requestScopes.set(row.requestId, scope);
    const fingerprint = JSON.stringify(row);
    const previous = attempts.get(row.attemptId);
    if (previous && previous.fingerprint !== fingerprint) return unavailable;
    attempts.set(row.attemptId, { row, fingerprint });
  }
  const rows = [...attempts.values()].map(item => item.row).filter(row =>
    (filter.stationId === undefined || row.stationId === filter.stationId) &&
    (filter.departmentId === undefined || row.departmentId === filter.departmentId) &&
    (filter.actorId === undefined || row.actorId === filter.actorId) &&
    (filter.provider === undefined || row.provider === filter.provider) &&
    (filter.modelId === undefined || row.modelId === filter.modelId));
  return {
    kind: 'complete' as const,
    totals: totals(rows),
    providers: providers.flatMap(provider => {
      const matching = rows.filter(row => row.provider === provider);
      return matching.length ? [{ provider, totals: totals(matching) }] : [];
    }),
  };
}
