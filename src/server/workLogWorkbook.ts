import JSZip from 'jszip';

type Cell = string | number | undefined;
type Sheet = { title: string; rows: Cell[][]; filter?: boolean; widths?: number[] };
const spreadsheet = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const relationship = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';

function xml(text: string) {
  return text.replace(/[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
    .replace(/_x[\dA-Fa-f]{4}_/g, token => '_x005F_' + token.slice(1))
    .replace(/[&<>"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[char]!);
}

function columnName(index: number) {
  let name = '';
  for (let number = index + 1; number > 0; number = Math.floor((number - 1) / 26)) {
    name = String.fromCharCode(65 + (number - 1) % 26) + name;
  }
  return name;
}

function worksheet({ rows, filter, widths }: Sheet) {
  const columnCount = Math.max(1, ...rows.map(row => row.length));
  const pane = filter ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '';
  const data = rows.map((row, rowIndex) => `<row r="${rowIndex + 1}"${rowIndex === 0 ? ' ht="28" customHeight="1"' : ''}>` + row.map((value, column) => {
    if (value === undefined) return '';
    const address = columnName(column) + (rowIndex + 1);
    const style = ` s="${rowIndex === 0 ? 1 : rowIndex % 2 === 0 ? 2 : 0}"`;
    if (typeof value === 'number' && Number.isFinite(value)) return `<c r="${address}"${style}><v>${value}</v></c>`;
    // Untrusted content stays in literal cells even if it begins with a spreadsheet formula prefix.
    return `<c r="${address}"${style} t="inlineStr"><is><t xml:space="preserve">${xml(String(value).slice(0, 32_767))}</t></is></c>`;
  }).join('') + '</row>').join('');
  const columns = Array.from({ length: columnCount }, (_, index) =>
    `<col min="${index + 1}" max="${index + 1}" width="${widths?.[index] ?? 26}" customWidth="1"/>`).join('');
  return declaration + `<worksheet xmlns="${spreadsheet}"><sheetViews><sheetView rightToLeft="1" showGridLines="0" workbookViewId="0">${pane}</sheetView></sheetViews>` +
    `<sheetFormatPr defaultRowHeight="21"/><cols>${columns}</cols><sheetData>${data}</sheetData>` +
    (filter ? `<autoFilter ref="A1:${columnName(columnCount - 1)}${Math.max(1, rows.length)}"/>` : '') + '</worksheet>';
}

export async function workLogWorkbook(sheets: Sheet[]) {
  const zip = new JSZip();
  const override = (part: string, mime: string) => `<Override PartName="/${part}" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.${mime}+xml"/>`;
  const rel = (id: string, type: string, path: string) => `<Relationship Id="${id}" Type="${relationship}/${type}" Target="${path}"/>`;
  const rels = (items: string) => declaration + `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${items}</Relationships>`;
  zip.file('[Content_Types].xml', declaration + '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>' +
    override('xl/workbook.xml', 'sheet.main') + override('xl/styles.xml', 'styles') +
    sheets.map((_, index) => override(`xl/worksheets/sheet${index + 1}.xml`, 'worksheet')).join('') + '</Types>');
  zip.file('_rels/.rels', rels(rel('rId1', 'officeDocument', 'xl/workbook.xml')));
  zip.file('xl/_rels/workbook.xml.rels', rels(sheets.map((_, index) =>
    rel(`rId${index + 1}`, 'worksheet', `worksheets/sheet${index + 1}.xml`)).join('') + rel('rIdStyles', 'styles', 'styles.xml')));
  zip.file('xl/workbook.xml', declaration + `<workbook xmlns="${spreadsheet}" xmlns:r="${relationship}"><sheets>` +
    sheets.map((sheet, index) => `<sheet name="${xml(sheet.title)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`).join('') + '</sheets></workbook>');
  zip.file('xl/styles.xml', declaration + `<styleSheet xmlns="${spreadsheet}">` +
    '<fonts count="2"><font><sz val="11"/><color rgb="FF172033"/><name val="Arial"/></font><font><b/><sz val="11"/><color rgb="FFFFFFFF"/><name val="Arial"/></font></fonts>' +
    '<fills count="4"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FF1E3A8A"/><bgColor indexed="64"/></patternFill></fill>' +
    '<fill><patternFill patternType="solid"><fgColor rgb="FFEFF6FF"/><bgColor indexed="64"/></patternFill></fill></fills>' +
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
    '<cellXfs count="3">' + [[0, 0], [1, 2], [0, 3]].map(([font, fill]) =>
      `<xf numFmtId="0" fontId="${font}" fillId="${fill}" borderId="0" xfId="0" applyFont="1" applyFill="1" applyAlignment="1"><alignment vertical="center" wrapText="1"/></xf>`).join('') + '</cellXfs>' +
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>');
  sheets.forEach((sheet, index) => zip.file(`xl/worksheets/sheet${index + 1}.xml`, worksheet(sheet)));
  return zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 3 } });
}
