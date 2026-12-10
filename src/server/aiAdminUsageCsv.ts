import { AI_ATTEMPT_OUTCOMES, type AiAdminUsageReport, type AiAttemptClassification } from '../shared/aiAdminUsageReport';
import { toCsv } from '../shared/csv';

type Value = string | number | null;
type Measure = { metric: string; value: Value; currency?: string; known?: number; unknown?: number };
type Totals = AiAdminUsageReport['totals'];

const categories = Object.keys(AI_ATTEMPT_OUTCOMES) as AiAttemptClassification[];

function measurements(totals: Totals): Measure[] {
  const { tokens, cost, latency, classifications } = totals;
  const rows: Measure[] = [
    { metric: 'requests', value: totals.requests },
    { metric: 'attempts', value: totals.attempts },
    { metric: 'outcomes.success', value: totals.outcomes.success },
    { metric: 'outcomes.failure', value: totals.outcomes.failure },
    { metric: 'outcomes.unknown', value: totals.outcomes.unknown },
    { metric: 'cost.unknown_attempts', value: cost.unknown },
  ];

  for (const kind of ['input', 'output', 'total'] as const) {
    const token = tokens[kind];
    rows.push({ metric: 'tokens.' + kind, value: token.sum, known: token.known, unknown: token.unknown });
  }
  for (const currency of cost.byCurrency) {
    for (const kind of ['actual', 'estimated'] as const) {
      const entry = currency[kind];
      rows.push({ metric: 'cost.' + kind, currency: currency.currency, value: entry.amount, known: entry.attempts });
    }
  }
  if (latency) {
    const samples = { known: latency.measured, unknown: latency.unmeasured };
    rows.push(
      { metric: 'latency.p50_ms', value: latency.p50Ms, ...samples },
      { metric: 'latency.p95_ms', value: latency.p95Ms, ...samples },
    );
  }
  if (classifications) {
    rows.push(
      { metric: 'classifications.classified', value: classifications.classified },
      { metric: 'classifications.unclassified', value: classifications.unclassified },
    );
    for (const category of categories) {
      rows.push({ metric: 'classifications.' + category, value: classifications.counts[category] });
    }
  }
  return rows;
}

/** The export deals only with the safe aggregate returned to the report view. */
export function aiAdminUsageCsv(report: AiAdminUsageReport): string {
  const columns = [
    'coverage', 'from_utc_inclusive', 'until_utc_exclusive', 'station', 'department',
    'scope', 'provider', 'metric', 'currency', 'value', 'known_attempts', 'unknown_attempts',
  ];
  const scope = [report.coverage, report.from, report.until, report.scope.stationName, report.scope.departmentName];
  const values = ({ metric, value, currency, known, unknown }: Measure) => [metric, currency, value, known, unknown];
  return toCsv([
    columns,
    [...scope, 'total', '', 'reservations', '', report.reservations, '', ''],
    ...measurements(report.totals).map(measure => [...scope, 'total', '', ...values(measure)]),
    ...report.providers.flatMap(row =>
      measurements(row.totals).map(measure => [...scope, 'provider', row.provider, ...values(measure)])),
  ]);
}
