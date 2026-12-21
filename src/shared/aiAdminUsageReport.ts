export const AI_USAGE_REPORT_PERMISSION = 'reports.ai_usage_read';
export const AI_USAGE_EXPORT_PERMISSION = 'reports.ai_usage_export';
export const AI_USAGE_REPORT_ENDPOINT = '/api/v1/reports/ai-usage';
export const AI_USAGE_CSV_ENDPOINT = AI_USAGE_REPORT_ENDPOINT + '/export.csv';
export const AI_USAGE_PDF_CHECK_ENDPOINT = AI_USAGE_REPORT_ENDPOINT + '/export.pdf/authorize';
export const AI_USAGE_SCHEDULE_ENDPOINT = AI_USAGE_REPORT_ENDPOINT + '/schedule';
export const AI_USAGE_SCHEDULE_CSV_ENDPOINT = AI_USAGE_SCHEDULE_ENDPOINT + '/latest.csv';
export type AiUsageExportCadence = 'weekly' | 'monthly';
export type AiUsageExportSchedule = {
  cadence: AiUsageExportCadence;
  lastReport: { from: string; until: string; generatedAt: string } | null;
};
export const AI_USAGE_MAX_DAYS = 31;
export const AI_ATTEMPT_OUTCOMES = {
  completed: 'success',
  'valid-empty': 'success',
  'rate-limited': 'failure',
  'insufficient-credit': 'failure',
  'upstream-timeout': 'unknown',
  'provider-failure': 'failure',
  'provider-invalid': 'failure',
  'delivery-unknown': 'unknown',
} as const;
export type AiAttemptClassification = keyof typeof AI_ATTEMPT_OUTCOMES;
export type AiAttemptFailure = Exclude<AiAttemptClassification, 'completed' | 'valid-empty'>;
export const AI_USAGE_CLASSIFICATION_LABELS = {
  completed: 'رد مكتمل',
  'valid-empty': 'رد صالح بلا اقتراحات',
  'rate-limited': 'حدّ طلبات المزوّد (429)',
  'insufficient-credit': 'رصيد المزوّد أو حصته غير كافٍ',
  'upstream-timeout': 'انتهت مهلة الاتصال',
  'provider-failure': 'فشل المزوّد',
  'provider-invalid': 'رد غير صالح',
  'delivery-unknown': 'التسليم غير مؤكّد',
} satisfies Record<AiAttemptClassification, string>;
export const AI_USAGE_PROVIDER_LABELS: Readonly<Record<string, string>> = {
  anthropic: 'Anthropic', deepseek: 'DeepSeek', gemini: 'Gemini', ollama: 'Ollama',
  openai: 'OpenAI', openrouter: 'OpenRouter', custom: 'مزوّد مخصّص',
};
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

export interface AiUsageClassifications {
  counts: Record<AiAttemptClassification, number>;
  classified: number;
  unclassified: number;
}

interface UsageTotals {
  requests: number;
  points?: number;
  attempts: number;
  outcomes: { success: number; failure: number; unknown: number };
  latency?: AiUsageLatency;
  classifications?: AiUsageClassifications;
  tokens: { input: TokenTotal; output: TokenTotal; total: TokenTotal };
  cost: {
    unknown: number;
    byCurrency: { currency: string; actual: CostTotal; estimated: CostTotal }[];
  };
}

export function aiUsageReportFileStem({ from, until }: Pick<AiAdminUsageReport, 'from' | 'until'>): string {
  return 'madar-ai-usage-' + from + '-' + until;
}

export function aiUsageCsvFilename(report: Pick<AiAdminUsageReport, 'from' | 'until'>): string {
  return aiUsageReportFileStem(report) + '.csv';
}

export interface AiAdminUsageReport {
  coverage: 'recorded-attempts-only';
  from: string;
  until: string;
  scope: { stationName: string; departmentName: string };
  reservations: number;
  services?: { group: string; successes: number; retries: number; pending: number; oldest?: number; averageUsd: string | null }[];
  totals: UsageTotals;
  providers: { provider: string; totals: UsageTotals }[];
}
