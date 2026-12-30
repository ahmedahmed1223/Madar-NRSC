import { spreadsheetZip, type SpreadsheetSheet } from '../../shared/spreadsheetWorkbook';
import type { DocSpec } from './model';

/** Generate the same sections as the preview, with independent tabs for the selected tables. */
export async function downloadUsageWorkbook(documentSpec: DocSpec, authorize:()=>Promise<boolean>) {
  const intro: SpreadsheetSheet = {title:'الملخص',widths:[40,72],rows:[[documentSpec.title,'مدار']]};
  const sheets=[intro];
  let heading='';
  for (const block of documentSpec.blocks) {
    if (block.t==='heading') {heading=block.text;intro.rows.push([heading]);}
    if (block.t==='meta') intro.rows.push(...block.rows);
    if (block.t==='metrics') intro.rows.push(...block.items.map(item=>[item.label,item.value]));
    if (block.t==='list') intro.rows.push(...block.items.map(item=>[item]));
    if (block.t==='paragraph') intro.rows.push([block.text]);
    if (block.t==='table') sheets.push({
      title:(String(sheets.length)+' '+heading).replace(/[:\\/?*\[\]]/g,' ').slice(0,31),
      widths:block.head.map(()=>28),filter:true,rows:[block.head,...block.rows.map(r=>r.cells)],
    });
  }
  const file=await spreadsheetZip(sheets).generateAsync({type:'blob',mimeType:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  if(!await authorize())return;
  const a = document.createElement('a');
  const url = URL.createObjectURL(file);
  a.download = documentSpec.fileName+'.xlsx';
  a.href=url;
  a.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
