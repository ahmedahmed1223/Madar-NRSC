import type { DocSpec } from './model';
import { renderHtml } from './renderHtml';
import { showPrintPreview, type PrintablePreview } from './printPreview';

export type ExportFormat = 'print' | 'pdf' | 'word';

async function downloadWord(doc: DocSpec, authorize?: PrintablePreview['authorizePrint']) {
  // The Word writer is loaded only when someone exports.
  const { renderDocx } = await import('./renderDocx');
  const blob = await renderDocx(doc);
  if (authorize && !await authorize(new AbortController().signal)) throw new Error('لا يمكن التصدير بعد تغيير التقرير أو الصلاحية');
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${doc.fileName}.docx`;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

export async function exportDocument(doc: DocSpec, format: ExportFormat, authorizePrint?: PrintablePreview['authorizePrint'], closeSignal?: AbortSignal): Promise<void> {
  if (format === 'word') return downloadWord(doc, authorizePrint);
  showPrintPreview({ title: doc.title, html: renderHtml(doc), landscape: doc.orientation === 'landscape', pdf: format === 'pdf', authorizePrint, closeSignal });
}
