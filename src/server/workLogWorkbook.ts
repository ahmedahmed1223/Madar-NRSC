import { spreadsheetZip, type SpreadsheetSheet } from '../shared/spreadsheetWorkbook';

export function workLogWorkbook(sheets: SpreadsheetSheet[]) {
  return spreadsheetZip(sheets).generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 3 } });
}
