import { aiAdminUsageMeasurements } from '../shared/aiAdminUsageMeasurements';
import type { AiAdminUsageReport } from '../shared/aiAdminUsageReport';
import { toCsv } from '../shared/csv';

/** The export deals only with the safe aggregate returned to the report view. */
export function aiAdminUsageCsv(report: AiAdminUsageReport): string {
  const columns = [
    'coverage', 'from_utc_inclusive', 'until_utc_exclusive', 'station', 'department',
    'scope', 'provider', 'metric', 'currency', 'value', 'known_attempts', 'unknown_attempts',
  ];
  const scope = [report.coverage, report.from, report.until, report.scope.stationName, report.scope.departmentName];
  return toCsv([
    columns,
    ...aiAdminUsageMeasurements(report).flatMap(({ provider, measures }) =>
      measures.map(({ metric, value, currency, known, unknown }) => [
        ...scope, provider === null ? 'total' : 'provider', provider ?? '', metric, currency, value, known, unknown,
      ])),
  ]);
}
