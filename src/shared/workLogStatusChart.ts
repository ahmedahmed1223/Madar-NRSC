import type { WorkLogReviewStatus } from './workLogReport';

const states = [
  { id: 'recorded', label: 'مسجّل' },
  { id: 'approved', label: 'معتمد' },
  { id: 'pending', label: 'بانتظار الاعتماد' },
  { id: 'returned', label: 'معاد للتعديل' },
] as const satisfies readonly { id: WorkLogReviewStatus; label: string }[];

/** Charts only the already authorized, fully filtered status totals. No record or employee identifiers. */
export function workLogStatusChartRows(totals: { total: number } & Record<WorkLogReviewStatus, number>) {
  return totals.total > 0 ? states.map(state => ({ ...state, value: totals[state.id] })) : [];
}
