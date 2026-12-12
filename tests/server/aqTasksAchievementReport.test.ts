import JSZip from 'jszip';
import { expect, it } from 'vitest';
import { aqAchievementReport, exportAqAchievementReport, type AqRehearsalSnapshot } from '../../src/server/aqTasksAchievementReport';

const scope = { stationId: 'training-a', departmentId: 'news', employeeId: 'one', workDay: '2026-12-12' };
const hidden = { ...scope, stationId: 'training-b', employeeId: 'two' };
const pair = { connectionId: 'aq-training', itemId: 'item-1', madarId: 'record-1', auditId: 'relation-1' };
function rehearsal(): AqRehearsalSnapshot {
  return {
    viewerId: 'manager', allowed: [scope], canExport: true,
    madar: Array.from({ length: 12 }, (_, index) =>
      ({ ...scope, title: 'عنوان متطابق', id: 'record-' + index, approvalId: 'approval-' + index })),
    aq: Array.from({ length: 8 }, (_, index) =>
      ({ ...scope, title: 'عنوان متطابق', connectionId: pair.connectionId, itemId: 'item-' + index,
        approvalId: 'partner-approval-' + index, confirmedMappingId: 'matched-one' })),
    links: [pair],
  };
}

it('exports 12 + 8 − 1 explicit match as 19 eligible rows without changing the original ledgers', async () => {
  const snapshot = rehearsal();
  const before = JSON.stringify(snapshot);
  const report = aqAchievementReport(snapshot);
  expect(report.totals).toEqual({ madar: 12, aq: 8, shared: 1, total: 19 });
  expect(report.rows.filter(row => row.source === 'مدار وAQ')).toHaveLength(1);
  const workbook = await JSZip.loadAsync(await exportAqAchievementReport(report.revision, () => snapshot));
  const totals = await workbook.file('xl/worksheets/sheet1.xml')!.async('string');
  const detail = await workbook.file('xl/worksheets/sheet2.xml')!.async('string');
  expect([...totals.matchAll(/<v>(\d+)<\/v>/g)].map(item => Number(item[1]))).toEqual([12, 8, 1, 19]);
  expect(detail.match(/<row /g)).toHaveLength(20);
  expect(detail.match(/مدار وAQ/g)).toHaveLength(1);
  expect(JSON.stringify(snapshot)).toBe(before);
});

it('keeps hidden, unmapped and unapproved evidence out of both counters and exports', async () => {
  const snapshot = rehearsal();
  const item = { ...snapshot.aq[0]!, title: 'عنوان محجوب' };
  const extended = { ...snapshot,
    madar: [...snapshot.madar, { ...snapshot.madar[0]!, ...hidden, id: 'other', title: item.title }],
    aq: [...snapshot.aq, snapshot.aq[0]!, { ...item, ...hidden, itemId: 'other' },
      { ...item, itemId: 'wrong-day', workDay: '2026-12-11' }, { ...item, itemId: 'wrong-department', departmentId: 'studio' },
      { ...item, itemId: 'missing-approval', approvalId: undefined }, { ...item, itemId: 'unknown', confirmedMappingId: undefined }],
    links: [pair, { ...pair, itemId: 'other' }],
  };
  const report = aqAchievementReport(extended);
  expect(report).toEqual(aqAchievementReport(snapshot));
  const zip = await JSZip.loadAsync(await exportAqAchievementReport(report.revision, () => extended));
  expect(await zip.file('xl/worksheets/sheet2.xml')!.async('string')).not.toContain(item.title);
  const other = aqAchievementReport({ ...extended, viewerId: 'second', allowed: [hidden] });
  expect(other.totals).toEqual({ madar: 1, aq: 1, shared: 0, total: 2 });
});

it('uses the connection and stable ID, ignores unaudited links and refuses conflicting visible mappings', () => {
  const snapshot = rehearsal();
  const extra = { ...snapshot.aq[0]!, connectionId: 'second-connection' };
  const result = aqAchievementReport({ ...snapshot, aq: [...snapshot.aq, extra], links: [{ ...pair, auditId: '' }] });
  expect(result.totals).toEqual({ madar: 12, aq: 9, shared: 0, total: 21 });
  expect(() => aqAchievementReport({ ...snapshot, links: [pair, { ...pair, itemId: 'item-2' }] }))
    .toThrow('aq_report_conflicting_evidence');
  expect(() => aqAchievementReport({ ...snapshot, allowed: [scope, hidden],
    aq: snapshot.aq.map(row => row.itemId === pair.itemId ? { ...row, ...hidden } : row) }))
    .toThrow('aq_report_conflicting_evidence');
});

it('withholds the file when the viewer, permitted population or export grant changes after review', async () => {
  const snapshot = rehearsal();
  const report = aqAchievementReport(snapshot);
  await expect(exportAqAchievementReport(report.revision, () => ({ ...snapshot, viewerId: 'other' })))
    .rejects.toThrow('aq_report_changed');
  for (const after of [{ ...snapshot, allowed: [] }, { ...snapshot, canExport: false }, undefined]) {
    let current: AqRehearsalSnapshot | undefined = snapshot;
    const output = exportAqAchievementReport(report.revision, () => current);
    current = after;
    await expect(output).rejects.toThrow(/aq_report_(changed|unavailable)/);
  }
});
