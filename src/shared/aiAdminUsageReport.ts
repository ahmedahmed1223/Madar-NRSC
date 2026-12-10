export const AI_USAGE_REPORT_PERMISSION = 'reports.ai_usage_read';
export const AI_USAGE_REPORT_ENDPOINT = '/api/v1/reports/ai-usage';
export const AI_USAGE_MAX_DAYS = 31;
export const UTC_DAY_MS = 86_400_000;

export function aiUsageWindow(from: string, until: string) {
  const start = Date.parse(from);
  const end = Date.parse(until);
  return Number.isFinite(start) && start >= 0 && Number.isFinite(end) &&
    end > start && end - start <= AI_USAGE_MAX_DAYS * UTC_DAY_MS
    ? { from: start, until: end }
    : null;
}

type TokenTotal = { sum: string | null; known: number; unknown: number };
type CostTotal = { amount: string | null; attempts: number };

export interface AiUsageLatency {
  measured: number;
  unmeasured: number;
  p50Ms: number | null;
  p95Ms: number | null;
}

interface UsageTotals {
  requests: number;
  attempts: number;
  outcomes: { success: number; failure: number; unknown: number };
  latency?: AiUsageLatency;
  tokens: { input: TokenTotal; output: TokenTotal; total: TokenTotal };
  cost: {
    unknown: number;
    byCurrency: { currency: string; actual: CostTotal; estimated: CostTotal }[];
  };
}

export interface AiAdminUsageReport {
  coverage: 'recorded-attempts-only';
  from: string;
  until: string;
  scope: { stationName: string; departmentName: string };
  reservations: number;
  totals: UsageTotals;
  providers: { provider: string; totals: UsageTotals }[];
}
