import { describe, expect, it } from 'vitest';
import JSZip from 'jszip';
import { makeWorkLogExport } from '../../src/server/workLogExport';
import { workLogReport, type WorkLogReportEntry } from '../../src/shared/workLogReport';
import type { WorkLogField } from '../../src/shared/workLogTemplates';

const names = {
  departments: new Map([['a', 'الأخبار'], ['b', 'البرامج']]), employees: new Map(), stations: new Map(),
};
function entry(departmentId: string, fields: WorkLogField[], values: WorkLogReportEntry['values']): WorkLogReportEntry {
  return { departmentId, employeeId: 'editor', workDate: '2026-12-10', templateId: 'sample', status: 'recorded',
    templateSnapshot: { id: 'sample', title: 'تسليم', reviewRequired: false, fields }, values };
}

async function detail(rows: WorkLogReportEntry[], choose = (_: string) => true) {
  const fields = workLogReport(rows, {}).excelFields.filter(field => choose(field.departmentId));
  const bytes = await makeWorkLogExport(rows, [], fields, {}, names);
  const zip = await JSZip.loadAsync(bytes!);
  return (await zip.file('xl/worksheets/sheet2.xml')!.async('string')).split('<row ').slice(1);
}

describe('work log Excel field selection', () => {
  it('keeps identical ids scoped across departments, historical labels and review states', async () => {
    const field: WorkLogField = { id: 'shared', kind: 'text', label: 'الوصف' };
    const a = entry('a', [field], { shared: 'الأول' });
    const b = entry('b', [field], { shared: 'الثاني' });
    const old = entry('a', [{ ...field, label: 'سابق' }], { shared: 'الثالث' });
    a.status = 'pending';
    b.status = 'returned';
    const [header, first, second, third] = await detail([a, b, old]);
    expect(header).toContain('الوصف · تسليم · الأخبار');
    expect(header).toContain('الوصف · تسليم · البرامج');
    expect(header).toContain('سابق');
    expect(first).toContain('r="A2"');
    expect(first).not.toContain('r="B2"');
    expect(second).toContain('r="B3"');
    expect(third).toContain('r="C4"');
    const limited = (await detail([a, b, old], id => id === 'a')).join('');
    expect(limited).toContain('الأول');
    expect(limited).not.toContain('الثاني');
    expect(limited).toContain('الثالث');
  });

  it('exports zero, false and lists, respects visibility and never substitutes raw reference ids', async () => {
    const row = entry('a', [
      { id: 'count', label: 'عدد', kind: 'number' },
      { id: 'ready', label: 'جاهز', kind: 'checkbox' },
      { id: 'when', label: 'التسليم', kind: 'time', visibleWhen: { fieldId: 'ready', values: ['true'] } },
      { id: 'areas', label: 'المناطق', kind: 'multiChoice' },
      { id: 'person', label: 'المستلم', kind: 'reference', referenceKind: 'employee' },
      { id: 'crew', label: 'الفريق', kind: 'referenceList', referenceKind: 'employee' },
      { id: 'review', label: 'تقييم خاص', kind: 'text', managerOnly: true },
    ], { count: 0, ready: false, when: '19:00', areas: ['الشمال', 'الجنوب'], person: 'raw-id', crew: ['raw-id-2'] });
    row.referenceListLabels = { crew: { 'raw-id-2': 'مشرف التحرير' } };
    const [header, data] = await detail([row]);
    expect(header).not.toContain('التسليم');
    expect(header).not.toContain('تقييم خاص');
    expect(data).not.toContain('19:00');
    expect(data).not.toContain('raw-id');
    expect(data).toContain('مشرف التحرير');
    expect(data).toContain('<v>0</v>');
    expect(data).toContain('>لا<');
    expect(data).toContain('الشمال، الجنوب');
  });
});
