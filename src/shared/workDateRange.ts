export interface WorkDateRange { from?: string; to?: string }

export function workDayMatchesRange(day: string, { from, to }: WorkDateRange): boolean {
  return (!from || day >= from) && (!to || day <= to);
}
