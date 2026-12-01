import type { BulletinSheetRow } from '../shared/bulletinImport';

interface WorkbookTextStream {
  on(event: 'data', listener: (chunk: string) => void): WorkbookTextStream;
  on(event: 'error', listener: (error: Error) => void): WorkbookTextStream;
  on(event: 'end', listener: () => void): WorkbookTextStream;
  pause(): void;
  resume(): void;
}

function xml(text: string): XMLDocument {
  if (/<!DOCTYPE/i.test(text)) throw new Error('بنية ملف Excel غير مدعومة.');
  const document = new DOMParser().parseFromString(text, 'application/xml');
  if (document.getElementsByTagName('parsererror').length) throw new Error('تعذّرت قراءة بنية Excel.');
  return document;
}

const elements = (parent: Document | Element, name: string) => Array.from(parent.getElementsByTagNameNS('*', name));
const cellText = (parent: Element) => elements(parent, 't').map(text => text.textContent ?? '').join('');

function durationStyles(document: XMLDocument): boolean[] {
  const custom = new Map(elements(document, 'numFmt').map(format =>
    [Number(format.getAttribute('numFmtId')), format.getAttribute('formatCode') ?? '']));
  const cellFormats = elements(document, 'cellXfs')[0];
  return cellFormats ? elements(cellFormats, 'xf').map(style => {
    const id = Number(style.getAttribute('numFmtId'));
    if ([20, 21, 45, 46, 47].includes(id)) return true;
    const format = custom.get(id)?.split(';')[0].trim();
    return !!format && /^(?:\[h\]|hh?|\[m\]|mm?|\[s\])(?::(?:hh?|mm?|ss?)){0,2}(?:\.0+)?$/i.test(format)
      && (format.includes(':') || format.startsWith('['));
  }) : [];
}

function formattedDuration(raw: string): string {
  const seconds = Math.round(Number(raw) * 86_400);
  if (!raw.trim() || !Number.isSafeInteger(seconds) || seconds < 0) return raw;
  const part = (value: number) => String(value).padStart(2, '0');
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60].map(part).join(':');
}

export async function readBulletinWorkbook(file: File) {
  if (!/\.xlsx$/i.test(file.name) || file.size > 8 * 1024 * 1024) {
    throw new Error('اختر ملف Excel بصيغة XLSX وحجم لا يتجاوز 8 ميغابايت.');
  }
  const { default: JSZip } = await import('jszip');
  const zip = await JSZip.loadAsync(await file.arrayBuffer());
  async function readXml(path: string): Promise<XMLDocument> {
    const entry = zip.file(path);
    if (!entry) throw new Error('تعذر العثور على ورقة العمل داخل ملف Excel.');
    const stream = (entry as unknown as { internalStream(type: 'string'): WorkbookTextStream }).internalStream('string');
    const chunks: string[] = [];
    let length = 0;
    return new Promise((resolve, reject) => {
      stream.on('data', chunk => {
        length += chunk.length;
        if (length > 12_000_000) {
          stream.pause();
          reject(new Error('إحدى أوراق Excel تتجاوز حد القراءة.'));
          return;
        }
        chunks.push(chunk);
      }).on('error', reject).on('end', () => {
        try { resolve(xml(chunks.join(''))); } catch (error) { reject(error); }
      }).resume();
    });
  }
  const workbook = await readXml('xl/workbook.xml');
  const relationships = await readXml('xl/_rels/workbook.xml.rels');
  const targets = new Map(elements(relationships, 'Relationship')
    .filter(item => item.getAttribute('TargetMode') !== 'External')
    .map(item => [item.getAttribute('Id'), item.getAttribute('Target')]));
  const shared = zip.file('xl/sharedStrings.xml')
    ? elements(await readXml('xl/sharedStrings.xml'), 'si').map(cellText)
    : [];
  const timeStyles = zip.file('xl/styles.xml') ? durationStyles(await readXml('xl/styles.xml')) : [];
  const sheets = elements(workbook, 'sheet').map(sheet => {
    const relation = Array.from(sheet.attributes).find(attr => attr.localName === 'id')?.value;
    const target = relation && targets.get(relation);
    return { name: sheet.getAttribute('name') || '', path: target?.startsWith('/') ? target.slice(1) : target && 'xl/' + target };
  }).filter(sheet => sheet.path && /^xl\/worksheets\/[\w.-]+\.xml$/i.test(sheet.path));

  return {
    names: sheets.map(sheet => sheet.name),
    async readSheet(index: number): Promise<BulletinSheetRow[]> {
      const sheet = sheets[index];
      if (!sheet?.path) throw new Error('اختر ورقة صالحة.');
      const document = await readXml(sheet.path);
      const rows: BulletinSheetRow[] = [];
      for (const row of elements(document, 'row')) {
        const number = Number(row.getAttribute('r'));
        if (!Number.isInteger(number) || number < 1) continue;
        const cells: BulletinSheetRow['cells'] = {};
        for (const cell of elements(row, 'c')) {
          const column = cell.getAttribute('r')?.match(/^[A-Z]{1,3}/)?.[0];
          if (!column) continue;
          const data = elements(cell, 'v')[0]?.textContent ?? '';
          const type = cell.getAttribute('t');
          const value = type === 's' ? shared[Number(data)] ?? '' : type === 'inlineStr' ? cellText(cell) : data;
          const isDuration = (!type || type === 'n') && timeStyles[Number(cell.getAttribute('s') ?? 0)];
          if (value.trim()) cells[column] = isDuration ? formattedDuration(value) : value;
        }
        if (Object.keys(cells).length) rows.push({ row: number, cells });
        if (rows.length > 2_000) throw new Error('قسّم الورقة إلى ملفات لا تتجاوز 2000 صف غير فارغ.');
      }
      return rows;
    },
  };
}
