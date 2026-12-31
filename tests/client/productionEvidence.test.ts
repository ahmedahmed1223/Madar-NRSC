import { expect, it } from 'vitest';
import { taskProductionEvidence, summarizeProductionEvidence } from '../../src/shared/productionEvidence';
const at = (h: number) => '2026-12-31T' + String(h).padStart(2, '0') + ':00:00.000Z';
const history = [
  { status: 'TODO', at: at(5), event: 'created' },
  { status: 'IN_PROGRESS', at: at(6), event: 'started' },
  { status: 'IN_REVIEW', at: at(8), event: 'submitted' },
  { status: 'IN_PROGRESS', at: at(9), event: 'returned' },
  { status: 'IN_REVIEW', at: at(10), event: 'submitted' },
  { status: 'COMPLETED', at: at(11), event: 'approved' },
];
it('reports complete recorded task lifecycle and separate observed wait/active time, not inferred attendance', () => {
  const task = {status: 'COMPLETED', statusHistory: history, dueDate: at(10), completedAt: at(11), estimateMinutes: 120, execution: {activeSeconds: 10800, endedAt: at(11)}};
  const result = taskProductionEvidence(task, 'UTC');
  expect(result).toMatchObject({ turnaroundMinutes: 360, queueMinutes: 60, reviewMinutes: 120, reworks: 1, firstReview: false, late: true, plannedMinutes: 120, actualMinutes: 180 });
  expect(summarizeProductionEvidence([result, taskProductionEvidence({ status: 'DONE' }, 'UTC')])).toMatchObject({ records: 2, turnaround: { count: 1, median: 360, p95: 360 }, firstReview: { eligible: 1, accepted: 0 }, deadlines: {known: 1, late: 1}, effort: {paired: 1, planned: 120, actual: 180} });
});
it('leaves historic/truncated timeline and unverified delivery unknown', () => {
  const task = { status: 'COMPLETED', statusHistory: history.slice(2), completedAt: at(11), dueDate: '2026-12-31' };
  expect(taskProductionEvidence(task, 'UTC')).toEqual({ late: false });
  expect(taskProductionEvidence({ ...task, completedAt: undefined }, 'UTC')).toEqual({});
});
