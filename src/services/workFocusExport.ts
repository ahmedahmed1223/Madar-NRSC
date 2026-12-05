import type { WorkFocus, WorkFocusDetail } from '../shared/workFocus';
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
  const blob = await spreadsheet.generateAsync({
    type: 'blob',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    compression: 'DEFLATE',
    compressionOptions: { level: 3 },
  });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = 'مدار-تقرير-المحدد.xlsx';
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
