import type { DocBlock, DocSpec } from './model';
import { scriptParts } from './model';
import { APP_ICON_URL, APP_NAME } from '../../shared/brand';
import arabicRegular from '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-400-normal.woff2?url';
import arabicBold from '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-arabic-700-normal.woff2?url';
import latinRegular from '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-latin-400-normal.woff2?url';
import latinBold from '@fontsource/ibm-plex-sans-arabic/files/ibm-plex-sans-arabic-latin-700-normal.woff2?url';

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string);

const multiline = (s: string) => esc(s).replace(/\n/g, '<br/>');

const cssString = (s: string) => `"${s.replace(/["\\<>\r\n\f]/g, c => `\\${c.charCodeAt(0).toString(16)} `)}"`;

function block(b: DocBlock): string {
  switch (b.t) {
    case 'heading':
      return `<h2>${esc(b.text)}</h2>`;
    case 'paragraph':
      return `<p class="${b.bold ? 'b' : ''} ${b.muted ? 'muted' : ''}">${multiline(b.text)}</p>`;
    case 'metrics':
      return `<div class="metric-grid">${b.items.map(item => `<div><strong>${esc(item.value)}</strong><b>${esc(item.label)}</b>${item.note ? `<small>${esc(item.note)}</small>` : ''}</div>`).join('')}</div>`;
    case 'meta':
      return `<table class="meta"><tbody>${b.rows
        .reduce<[string, string][][]>((acc, r, i) => {
          if (i % 2 === 0) acc.push([r]);
          else acc[acc.length - 1].push(r);
          return acc;
        }, [])
        .map((pair) => `<tr>${pair.map(([k, v]) => `<th>${esc(k)}</th><td>${multiline(v)}</td>`).join('')}${pair.length === 1 ? '<th></th><td></td>' : ''}</tr>`)
        .join('')}</tbody></table>`;
    case 'table': {
      const cols = b.head.length;
      const colgroup = b.widths ? `<colgroup>${b.widths.map((w) => `<col style="width:${w}%"/>`).join('')}</colgroup>` : '';
      const rows = b.rows
        .map((r) =>
          r.kind === 'group'
            ? `<tr class="group"><td colspan="${cols}">${esc(r.cells[0])}</td></tr>`
            : `<tr class="${r.kind || ''}">${r.cells.map((c, i) => `<td class="${b.mono?.includes(i) ? 'mono' : ''}">${multiline(c)}</td>`).join('')}</tr>`
        )
        .join('');
      return `<table class="grid">${colgroup}<thead><tr>${b.head.map((h) => `<th>${esc(h)}</th>`).join('')}</tr></thead><tbody>${rows || `<tr><td colspan="${cols}" class="muted">—</td></tr>`}</tbody></table>`;
    }
    case 'list':
      return `<${b.ordered ? 'ol' : 'ul'}>${b.items.map((i) => `<li>${multiline(i)}</li>`).join('')}</${b.ordered ? 'ol' : 'ul'}>`;
    case 'script':
      return `<div class="script">${scriptParts(b.text)
        .map((p) => (p.cue ? `<span class="cue">${esc(p.text)}</span>` : multiline(p.text)))
        .join('')}</div>`;
    case 'pagebreak':
      return '<div class="pb"></div>';
  }
}

/** The same A4 document is displayed in the preview and printed by the browser. */
export function renderHtml(doc: DocSpec): string {
  const landscape = doc.orientation === 'landscape';
  return `<!doctype html><html lang="ar" dir="rtl"><head><meta charset="utf-8"><title>${esc(doc.fileName)}</title>
<style>
  @font-face { font-family: 'IBM Plex Sans Arabic'; font-weight: 400; src: url(${cssString(arabicRegular)}) format('woff2'); }
  @font-face { font-family: 'IBM Plex Sans Arabic'; font-weight: 700; src: url(${cssString(arabicBold)}) format('woff2'); }
  @font-face { font-family: 'IBM Plex Sans Arabic'; font-weight: 400; unicode-range: U+0000-00FF; src: url(${cssString(latinRegular)}) format('woff2'); }
  @font-face { font-family: 'IBM Plex Sans Arabic'; font-weight: 700; unicode-range: U+0000-00FF; src: url(${cssString(latinBold)}) format('woff2'); }
  @page { size: A4 ${landscape ? 'landscape' : 'portrait'}; margin: 18mm 12mm 16mm;
    @top-right { content: ${cssString(doc.organization || '')}; font: 9pt 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif; color: #475569; }
    @top-left { content: ${cssString(doc.title)}; font: 9pt 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif; color: #475569; }
    @bottom-center { content: "صفحة " counter(page) " من " counter(pages); font: 9pt 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif; color: #475569; }
    @bottom-right { content: ${cssString(doc.footerNote || '')}; font: 8pt 'IBM Plex Sans Arabic', Tahoma, Arial, sans-serif; color: #94a3b8; }
  }
  * { box-sizing: border-box; }
  body { font-family: 'IBM Plex Sans Arabic', 'Segoe UI', Tahoma, 'Noto Sans Arabic', Arial, sans-serif; color: #0f172a; font-size: 11pt; margin: 0; line-height: 1.6; background: #e2e8f0; }
  .sheet { background: #fff; margin: 0 auto; padding: 18mm 12mm 16mm; min-height: ${landscape ? '210mm' : '297mm'}; overflow-wrap: anywhere; }
  @media screen { .pb { border-top: 1px dashed #94a3b8; margin: 12mm 0; } }
  .madar-brand { display:flex; align-items:center; gap:12px; color:#1d4ed8; border-bottom:1px solid #94a3b8; padding-bottom:8px; margin-bottom:14px; font-weight:700; }
  .madar-brand img { width:38px; height:38px; object-fit:contain; }
  .metric-grid { display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); border-block:1px solid #94a3b8; margin:12px 0; break-inside:avoid; }
  .metric-grid > div { display:flex; flex-direction:column; border-inline-start:1px solid #cbd5e1; padding:8px; }
  .metric-grid > div:first-child { border:0; }
  .metric-grid strong { color:#1d4ed8; font-size:22pt; line-height:1.2; }
  .metric-grid b { font-size:10pt; } .metric-grid small { color:#475569; font-size:8pt; }
  h1 { font-size: 18pt; margin: 0 0 2px; } .sub { color: #475569; font-size: 10pt; margin-bottom: 10px; }
  h2 { font-size: 13pt; margin: 16px 0 6px; padding-bottom: 3px; border-bottom: 2px solid #0f172a; break-after: avoid; }
  p { margin: 4px 0; orphans: 2; widows: 2; } .b { font-weight: 700; } .muted { color: #475569; }
  h1, .sub, .b:has(+ ul), .b:has(+ ol), tr.group { break-after: avoid; }
  h1, h2 { line-height: 1.45; text-wrap: balance; }
  table { width: 100%; border-collapse: collapse; margin: 6px 0; }
  table.meta th { background: #f1f5f9; text-align: right; width: 16%; font-weight: 700; }
  table.meta th, table.meta td { border: 1px solid #cbd5e1; padding: 4px 6px; vertical-align: top; font-size: 10pt; }
  table.grid th { background: #e8eef2; color: #0f172a; font-weight: 700; font-size: 10pt; padding: 5px; text-align: right; border: 1px solid #94a3b8; }
  table.grid td { border: 1px solid #cbd5e1; padding: 4px 5px; vertical-align: top; font-size: 9.5pt; }
  table.grid thead { display: table-header-group; } table.grid tr { break-inside: avoid; }
  tr.group td { background: #e0e7ff; font-weight: 700; } tr.muted td { color: #475569; } tr.strong td { font-weight: 700; }
  .mono { font-family: 'IBM Plex Mono', Consolas, 'Courier New', monospace; direction: ltr; text-align: center; }
  .script { font-size: 20pt; line-height: 2; white-space: pre-wrap; margin: 8px 0 12px; }
  .cue { font-size: 12pt; color: #1d4ed8; font-weight: 700; }
  .pb { break-after: page; height: 0; }
  ul, ol { margin: 4px 0; padding-right: 22px; }
  li { break-inside: avoid; line-height: 1.75; padding-inline-start: 3px; margin-bottom: 4px; }
  li::marker { color: #006073; font-weight: 700; }
  @media print { body { background: #fff; } .sheet { margin: 0; padding: 0; min-height: 0; } }
</style></head><body>
<div class="sheet">
${doc.brand === 'madar' ? `<div class="madar-brand"><img src="${APP_ICON_URL}" alt=""/><span>${APP_NAME} | تقرير إداري داخلي</span></div>` : ''}
<h1>${esc(doc.title)}</h1>
${doc.subtitle ? `<div class="sub">${esc(doc.subtitle)}</div>` : ''}
${doc.blocks.map(block).join('\n')}
</div>
</body></html>`;
}
