import { AI_USAGE_CLASSIFICATION_LABELS, type AiAdminUsageReport, type AiAttemptClassification } from './aiAdminUsageReport';

type Value = string | number | null;
export type AiUsageMeasure = { metric: string; label: string; value: Value; currency?: string; known?: number; unknown?: number };
type Totals = AiAdminUsageReport['totals'];

const categories = Object.keys(AI_USAGE_CLASSIFICATION_LABELS) as AiAttemptClassification[];
const tokenLabels = { input: 'رموز الإدخال', output: 'رموز الإخراج', total: 'إجمالي الرموز المبلّغ عنه' } as const;
const costLabels = { actual: 'التكلفة الفعلية', estimated: 'التكلفة التقديرية' } as const;

function measurements(totals: Totals): AiUsageMeasure[] {
  const { tokens, cost, latency, classifications } = totals;
  const rows: AiUsageMeasure[] = [
    { metric: 'requests', label: 'الطلبات', value: totals.requests },
    { metric: 'attempts', label: 'المحاولات', value: totals.attempts },
    { metric: 'outcomes.success', label: 'محاولات ناجحة', value: totals.outcomes.success },
    { metric: 'outcomes.failure', label: 'محاولات فاشلة', value: totals.outcomes.failure },
    { metric: 'outcomes.unknown', label: 'محاولات بنتيجة غير معلومة', value: totals.outcomes.unknown },
    { metric: 'cost.unknown_attempts', label: 'محاولات بتكلفة غير معلومة', value: cost.unknown },
  ];

  for (const kind of ['input', 'output', 'total'] as const) {
    const token = tokens[kind];
    rows.push({ metric: 'tokens.' + kind, label: tokenLabels[kind], value: token.sum, known: token.known, unknown: token.unknown });
  }
  for (const currency of cost.byCurrency) {
    for (const kind of ['actual', 'estimated'] as const) {
      const entry = currency[kind];
      rows.push({ metric: 'cost.' + kind, label: costLabels[kind], currency: currency.currency, value: entry.amount, known: entry.attempts });
    }
  }
  if (latency) {
    const samples = { known: latency.measured, unknown: latency.unmeasured };
    rows.push(
      { metric: 'latency.p50_ms', label: 'وسيط زمن الاستجابة (مللي ثانية)', value: latency.p50Ms, ...samples },
      { metric: 'latency.p95_ms', label: 'المئين ٩٥ لزمن الاستجابة (مللي ثانية)', value: latency.p95Ms, ...samples },
    );
  }
  if (classifications) {
    rows.push(
      { metric: 'classifications.classified', label: 'محاولات مصنّفة', value: classifications.classified },
      { metric: 'classifications.unclassified', label: 'محاولات غير مصنّفة', value: classifications.unclassified },
    );
    for (const category of categories) {
      rows.push({ metric: 'classifications.' + category, label: AI_USAGE_CLASSIFICATION_LABELS[category], value: classifications.counts[category] });
    }
  }
  return rows;
}

/** The browser and both export formats receive the same totals, currency values and denominators. */
export function aiAdminUsageMeasurements(report: AiAdminUsageReport): { provider: string | null; measures: AiUsageMeasure[] }[] {
  return [
    { provider: null, measures: [{ metric: 'reservations', label: 'الحجوزات غير المسوّاة', value: report.reservations }, ...measurements(report.totals)] },
    ...report.providers.map(row => ({ provider: row.provider, measures: measurements(row.totals) })),
  ];
}
