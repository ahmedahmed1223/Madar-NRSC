import { expect, it } from 'vitest';
import { workLogReport, type WorkLogReportEntry } from '../../src/shared/workLogReport';

const base = { employeeId: 'staff', departmentId: 'field', stationId: 'gaza', workDate: '2026-12-08', templateId: 'test', status: 'approved' as const };
const date = '2026-12-08T10:30:00Z';
const task = { kind: 'task' as const, id: 'task-a' };
const card = { kind: 'productionCard' as const, id: 'card-a' };
const count = (...rows: WorkLogReportEntry[]) => workLogReport(rows, {}).totals;

it('preserves distinct dates, people, scopes and manual work while matching one known task event', () => {
  const auto = { ...base, source: task, delivery: { completedAt: date } };
  expect(count(auto, { ...auto }, { ...base, source: task }, { ...base, source: task, employeeId: 'other' },
    { ...base, source: task, workDate: '2026-12-07' }, { ...base, source: task, stationId: 'other' },
    { ...base }, { ...base, status: 'returned', source: task })).toMatchObject({ total: 8, counted: 5, approved: 7, returned: 1 });
});

it('does not infer that a parent card or an ambiguous repeated task completion is one delivery', () => {
  const a = { ...base, source: card, delivery: { stepId: 'a', completedAt: date } };
  const b = { ...a, delivery: { stepId: 'b', completedAt: date } };
  const repeatedA = { ...a, delivery: { stepId: 'a', completedAt: '2026-12-08T10:31:00Z' } };
  const taskFirst = { ...base, source: task, delivery: { completedAt: date } };
  const taskSecond = { ...base, source: task, delivery: { completedAt: '2026-12-08T10:31:00Z' } };
  expect(count(a, { ...a }, b, repeatedA, { ...base, source: card })).toMatchObject({ total: 5, counted: 4 });
  expect(count(taskFirst, taskSecond, { ...base, source: task })).toMatchObject({ total: 3, counted: 3 });
});

it('does not infer which of two same-task manual sessions matches one automatic delivery', () => {
  const auto = { ...base, source: task, delivery: { completedAt: date } };
  const partial = { ...base, source: task, values: { shootingStatus: 'مكتمل جزئيًا', duration: 20 } };
  const final = { ...base, source: task, values: { shootingStatus: 'مكتمل', duration: 40 } };
  expect(count(auto, partial, final)).toMatchObject({ total: 3, counted: 3 });
});
