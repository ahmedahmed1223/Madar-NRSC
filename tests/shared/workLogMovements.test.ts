import { expect, it } from 'vitest';
import { workLogReport, type WorkLogReportEntry } from '../../src/shared/workLogReport';
import { workLogEntriesError } from '../../src/shared/workLogBatch';

it('retains ten movements for seven sources without exposing raw source identifiers', () => {
  const rows: WorkLogReportEntry[] = Array.from({ length: 10 }, (_, i) => ({
    employeeId: 'staff', departmentId: 'd', stationId: 's', workDate: '2026-12-10', templateId: 't', status: 'approved',
    source: { kind: 'media', id: 'asset-' + (i % 7) },
  }));
  const report = workLogReport(rows, {});
  expect(report.movements).toHaveLength(10);
  expect(report.uniqueMaterials).toBe(7);
  expect(JSON.stringify(report.movements)).not.toContain('asset-');
  const entry = (i: number) => ({ source: rows[i].source, templateId: 't', values: { title: 'نفس العنوان' } });
  const templates = [{ id: 't', title: 'المادة', fields: [], reviewRequired: false }];
  expect(workLogEntriesError([entry(0), entry(1)], templates)).toBeNull();
  expect(workLogEntriesError([entry(0), entry(7)], templates)).toContain('يتكرر');
});
