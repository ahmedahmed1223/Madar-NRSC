import type { WorkFocus, WorkFocusDetail, WorkFocusUsageReport } from '../shared/workFocus';
import { spreadsheetZip } from '../shared/spreadsheetWorkbook';

export async function exportWorkFocus(focus: WorkFocus, totals: WorkFocusDetail['totals'], rows: string[][]) {
  const spreadsheet = spreadsheetZip([
    { title: 'المحدد', widths: [24, 55], rows: [
      ['البند', 'القيمة'], ['العنوان', focus.title], ['التصنيف', focus.category?.name ?? 'بدون تصنيف'], ['النتيجة المتوقعة', focus.expectedOutcome],
      ['تاريخ البدء', focus.startsOn], ['تاريخ الانتهاء', focus.endsOn],
      ['المرتبطة', totals.linked], ['المكتملة', totals.completed], ['المعتمدة', totals.approved], ['المتأخرة', totals.overdue],
      ['السجلات المدرجة بعد التصفية', rows.length],
    ] },
    { title: 'السجلات', filter: true, widths: [20, 54, 24, 18, 26, 26],
      rows: [['النوع', 'العنوان', 'الحالة', 'التاريخ', 'القسم', 'المحطة'], ...rows] },
  ]);
  await downloadWorkbook(spreadsheet, 'مدار-تقرير-المحدد.xlsx');
}

export async function exportWorkFocusUsage(report: WorkFocusUsageReport, rows: WorkFocusUsageReport['rows'], filters: string[][]) {
  const { totals } = report;
  const states = { OPEN: 'مفتوح', CLOSED: 'مغلق', ARCHIVED: 'مؤرشف' };
  const spreadsheet = spreadsheetZip([
    { title: 'ملخص الاستخدام', widths: [30, 48], rows: [
      ['المؤشر', 'القيمة'], ['من تاريخ', report.from], ['إلى تاريخ', report.to], ...filters,
      ['المحددات في الفترة', totals.focuses], ['محددات استُخدمت', totals.used], ['السجلات المرتبطة دون تكرار', totals.linked],
      ['المكتملة', totals.completed], ['المعتمدة', totals.approved], ['المتأخرة', totals.overdue],
    ] },
    { title: 'المحددات', filter: true, widths: [43, 38, 26, 16, 16, 16, 13, 13, 13, 13], rows: [
      ['المحدد', 'الموضوع الرئيسي', 'التصنيف', 'الحالة', 'بدء المحدد', 'نهاية المحدد', 'المرتبطة', 'المكتملة', 'المعتمدة', 'المتأخرة'],
      ...rows.map(row => [row.title, row.parentTitle, row.category, states[row.state], row.startsOn, row.endsOn, row.linked, row.completed, row.approved, row.overdue]),
    ] },
  ]);
  await downloadWorkbook(spreadsheet, 'مدار-استخدام-المحددات.xlsx');
}

export async function downloadWorkbook(spreadsheet: ReturnType<typeof spreadsheetZip>, fileName: string) {
  const blob = await spreadsheet.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
