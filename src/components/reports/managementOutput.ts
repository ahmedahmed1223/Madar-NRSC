import type { ManagementResult, ReportLayout, Section } from '../../shared/managementReports';
import { sectionNames } from '../../shared/managementReports';
import type { DocBlock } from '../../services/documents/model';
import { fileNameOf } from '../../services/documents/model';
import type { SpreadsheetSheet } from '../../shared/spreadsheetWorkbook';

export const orderedMetrics = (report: ManagementResult, layout: ReportLayout) =>
  layout.metrics.length ? layout.metrics.flatMap((key) => report.metrics.filter((m) => m.id === key)) : report.metrics;
export function managementOutput(report: ManagementResult, layout: ReportLayout, subtitle: string) {
  const sheets: SpreadsheetSheet[] = [];
  const blocks: DocBlock[] = [];
  const lines = [layout.title, subtitle];
  const metrics = orderedMetrics(report, layout);
  const point = (section: Section, head: string[], rows: (string | number)[][]) => {
    const title = sectionNames[section];
    sheets.push({ title, rows: [head, ...rows], filter: true });
    blocks.push({ t: 'heading', text: title }, { t: 'table', head, rows: rows.map((r) => ({ cells: r.map(String) })) });
  };
  for (const section of layout.sections) {
    if (section === 'metrics') {
      point(
        section,
        ['المؤشر', 'القيمة', 'الوحدة', ...(report.previous ? ['الفترة السابقة'] : []), 'ملاحظات'],
        metrics.map((m) => [
          m.label,
          m.value ?? 'غير متاح',
          m.unit || '',
          ...(report.previous ? [report.previous.find((p) => p.id === m.id)?.value ?? 'غير متاح'] : []),
          m.note || '',
        ]),
      );
      for (const m of metrics)
        lines.push('• ' + m.label + ' — ' + (m.value ?? 'غير متاح') + (m.unit ? ' ' + m.unit : ''));
    }
    if (section === 'ranking') {
      point(
        section,
        [layout.group === 'administrative' ? 'التبعية الإدارية' : 'المجموعة', 'السجلات المطابقة'],
        report.ranking.map((r) => [r.label, r.value]),
      );
      for (const r of report.ranking.slice(0, 10)) lines.push('• ' + r.label + ' — ' + r.value);
    }
    if (section === 'trend')
      point(
        section,
        ['التاريخ', 'السجلات المطابقة'],
        report.trends.map((r) => [r.at, r.value]),
      );
    if (section === 'records') {
      point(
        section,
        report.columns,
        report.rows.map((r) => r.cells),
      );
      lines.push('• السجلات المطابقة — ' + report.matching);
    }
  }
  sheets.unshift({
    title: 'نطاق التقرير',
    rows: [
      ['مدار', layout.title],
      ['النطاق', subtitle],
      ['وقت الحساب', report.asOf],
      ...report.notes.map((n) => ['ملاحظة', n]),
    ],
    widths: [23, 80],
  });
  for (const text of report.notes) blocks.push({ t: 'paragraph', text, muted: true });
  return { sheets, blocks, summary: lines.concat(report.notes.map((t) => '• ' + t)).join('\n') };
}
export type OutputKind = 'word' | 'pdf' | 'excel' | 'copy';
export async function deliverReport(
  kind: OutputKind,
  report: ManagementResult,
  layout: ReportLayout,
  subtitle: string,
  authorize: (signal: AbortSignal) => Promise<boolean>,
  signal: AbortSignal,
) {
  const { blocks, sheets, summary } = managementOutput(report, layout, subtitle);
  const fileName = fileNameOf('مدار', layout.title, report.asOf.slice(0, 10));
  if (kind === 'pdf' || kind === 'word') {
    const { exportDocument } = await import('../../services/documents/exportDoc');
    signal.throwIfAborted();
    return exportDocument(
      {
        title: layout.title,
        blocks,
        fileName,
        brand: 'madar',
        orientation: 'landscape',
        subtitle,
        footerNote: 'تاريخ إعداد التقرير ' + report.asOf,
      },
      kind,
      authorize,
      signal,
    );
  }
  const blob =
    kind === 'excel'
      ? await (await import('../../shared/spreadsheetWorkbook'))
          .spreadsheetZip(sheets)
          .generateAsync({ type: 'blob', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' })
      : null;
  signal.throwIfAborted();
  if (!(await authorize(signal))) throw Error('تغيّرت صلاحيات التقرير. أعد المعاينة.');
  signal.throwIfAborted();
  if (!blob) {
    await navigator.clipboard.writeText(summary);
    return;
  }
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.download = fileName + '.xlsx';
    a.href = url;
    a.click();
  } finally {
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }
}
