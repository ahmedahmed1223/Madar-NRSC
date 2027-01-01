import { managementPath } from './managementReports';

export const affiliationPath = managementPath + '/affiliations';
export type AffiliationKind = 'employee' | 'department';
export interface AffiliationDecision {
  from: string;
  station: string;
  stationName: string;
  recordedAt: string;
}
export interface AffiliationHistory {
  version: number;
  history: AffiliationDecision[];
}
export interface AffiliationOptions {
  stations: { id: string; name: string }[];
  departments: { id: string; name: string }[];
  zone: string;
  today: string;
}

/** End dates are implicit. Corrections on the same civil date keep their audit history. */
export function effectiveDecision(history: readonly AffiliationDecision[], day: string) {
  let result: AffiliationDecision | undefined;
  for (const entry of history) {
    if (entry.from <= day && (!result || entry.from >= result.from)) result = entry;
  }
  return result;
}
