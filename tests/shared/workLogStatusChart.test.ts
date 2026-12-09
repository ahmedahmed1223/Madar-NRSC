import { expect, it } from 'vitest';
import { workLogReport, type WorkLogReportEntry } from '../../src/shared/workLogReport';
import { workLogStatusChartRows } from '../../src/shared/workLogStatusChart';

const base = { employeeId: 'private-employee', departmentId: 'private-department', stationId: 'private-station', workDate: '2026-09-04', templateId: 'private-template' };
const record = (status: WorkLogReportEntry['status'], extra: Partial<WorkLogReportEntry> = {}): WorkLogReportEntry => ({ ...base, status, ...extra });

it('projects only actual status codes and Arabic labels from the full applied report', () => {
  const scoped = [
    ...Array.from({ length: 60 }, () => record('recorded')), record('approved'), record('pending'), record('returned'),
    record('recorded', { workDate: '2026-09-01' }), record('approved', { stationId: 'elsewhere' }),
    record('approved', { departmentId: 'elsewhere' }),
  ];
  const { totals } = workLogReport(scoped, { from: '2026-09-04', to: '2026-09-04', stationId: base.stationId, departmentId: base.departmentId });
  const rows = workLogStatusChartRows(totals);
  expect(rows.map(({ id, value }) => ({ id, value }))).toEqual([
    { id: 'recorded', value: 60 }, { id: 'approved', value: 1 }, { id: 'pending', value: 1 }, { id: 'returned', value: 1 },
  ]);
  expect(rows.reduce((sum, row) => sum + row.value, 0)).toBe(totals.total);
  expect(JSON.stringify(rows)).not.toMatch(/private-|elsewhere/);
});

it('distinguishes two status records linked to one counted achievement', () => {
  const source = { kind: 'task' as const, id: 'private-task-source' };
  const records = [
    record('recorded', { source, delivery: { completedAt: '2026-09-04T10:00:00Z' } }),
    record('approved', { source }),
  ];
  const { totals } = workLogReport(records, {});
  expect(totals).toMatchObject({ total: 2, counted: 1 });
  expect(workLogStatusChartRows(totals).map(row => row.value)).toEqual([1, 1, 0, 0]);
  expect(workLogStatusChartRows(workLogReport([], {}).totals)).toEqual([]);
});
