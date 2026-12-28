// Only the trusted Windows controller has a row store. No edits here ever
// invoke the output channel or change the signed package.
import { stateData } from './operatorStates.mjs';
const element=id=>document.getElementById(id);
const tables=new Map();
const activeRows=new Map();
let current, currentKey, editing, onSelect, busy=false;
const maxRows=100;
const desktop=window.madarLayout;
const outstanding=new Map();
const failed=new Set();
let locations, unavailable=false;

function showSave() {
  if (!locations) return;
  const status=element('rows-save');
  status.hidden=false;
  status.dataset.state=unavailable || failed.size ? 'error' : outstanding.size ? 'saving' : 'saved';
  const text=unavailable ? 'تعذّرت قراءة جداول بعض القوائم. لم تُستبدل نسختها المحفوظة.' :
    failed.size ? 'لم تُحفظ كل الصفوف. راجع البيانات ومساحة التخزين.' :
    outstanding.size ? 'جارٍ الحفظ…' : 'محفوظ محليًا';
  if (status.textContent!==text) status.textContent=text;
  element('rows-retry').hidden=!failed.size;
}
function snapshot(table) {
  return { ...table.location, selected:table.selected, rows:table.rows.map(({id,values})=>({id,values})) };
}
async function persist(table) {
  const request=snapshot(table);
  outstanding.set(table,request);
  failed.delete(table);
  showSave();
  let ok=false;
  try { ok=await desktop.saveRows(table.list,request); } catch { /* keep unsaved rows available */ }
  if (outstanding.get(table)!==request) return;
  outstanding.delete(table);
  if (!ok) failed.add(table);
  showSave();
}
function address(key) {
  const [index,slotId,stateId]=typeof key==='number'?[key]:JSON.parse(key);
  const {list,cue}=locations[index];
  return {list,location:{cue,slotId,stateId}};
}
export async function restoreTables(playlists,restored) {
  if (!desktop?.readRows || !desktop.saveRows) return;
  locations=[];
  for (const [list,{first,count}] of playlists.entries()) {
    for (let cue=0;cue<count;cue++) locations[first+cue]={list,cue};
  }
  const saved=await desktop.readRows().catch(()=>null);
  for (const [number,list] of playlists.entries()) {
    const entry=saved?.[number];
    if (!entry?.ok) { unavailable=true; continue; }
    for (const record of entry.tables) {
      const index=list.first+record.cue;
      const key=record.slotId==null ? index : JSON.stringify([index,record.slotId,record.stateId]);
      const table={...address(key),selected:record.selected,
        rows:record.rows.map((item,i)=>({...item,original:i===0}))};
      tables.set(key,table);
      if (entry.unsaved) failed.add(table);
      restored(index,key,record);
    }
  }
  element('rows-retry').onclick=()=>{ for (const table of [...failed]) void persist(table); };
  showSave();
}
function preparationBlock(key,source) {
  const active=activeRows.get(key);
  if (!active) return 'اختر القالب والمسار المعروضين أولًا.';
  if (busy || active.waiting) return 'انتظر تأكيد العرض وانتهاء الأمر الحالي.';
  if (active.uncertain || !stateData(source,active.values)) return 'تعذّر تأكيد بيانات العرض. افحص الطبقة أولًا.';
  if (!source.fields.length) return 'لا توجد حقول قابلة للتحرير.';
  if (tables.get(key)?.rows.length>=maxRows) return 'الجدول ممتلئ. الحد الأقصى 100 صف.';
  return '';
}
export function canPrepareRow(key,source,layer) {
  const active=activeRows.get(key);
  return !!active && active.layer===layer.layer && active.revision===layer.revision &&
    !preparationBlock(key,source);
}
function controls() {
  if (!current) return;
  const row=current.rows[current.selected];
  const locked=busy || !editing.fields.length;
  const active=activeRows.get(currentKey);
  const live=active && current.rows.find(item=>item.id===active.rowId);
  const prepare=element('row-prepare');
  if (prepare) {
    const reason=preparationBlock(currentKey,editing);
    prepare.disabled=!!reason;
    prepare.title=reason || 'نسخ بيانات العرض المؤكدة إلى صف جديد دون تغيير الطبقة المعروضة';
  }
  element('row-add').disabled=element('row-copy').disabled=locked || current.rows.length>=maxRows;
  element('row-remove').disabled=locked || row.original || row===live;
  element('row-undo').hidden=!current.undo;
  element('row-undo').disabled=locked || current.rows.length>=maxRows;
  const confirmed=active && !active.uncertain && !active.waiting && active.values;
  const changed=confirmed && live && editing.fields.some((field,i)=>
    (live.values[i]??'').trim()!==(active.values[field.key]??''));
  const label=!active ? 'الصف '+(current.selected+1)+' من '+current.rows.length :
    !confirmed ? 'العرض غير مؤكّد · الصف '+(current.selected+1) :
    (live?'المعروض '+(current.rows.indexOf(live)+1):'المعروض بلا رقم') +
      (row!==live?' · المجهّز '+(current.selected+1):changed?' · تعديل محلي':'');
  const count=element('row-count');
  if (count.textContent!==label) count.textContent=label;
  for (const item of current.rows) {
    const displayed=!!confirmed && item===live;
    const prepared=!!confirmed && item===row && item!==live;
    item.tr.classList.toggle('is-active',displayed);
    item.tr.classList.toggle('is-prepared',prepared);
    item.tr.setAttribute('aria-selected',String(item===row));
    item.pick.disabled=busy;
    item.pick.title=displayed ? changed?'صف العرض مع تعديلات محلية لم تُرسل':'هذا الصف معروض' :
      prepared?'هذا الصف مجهّز للمعاينة':'اختيار للتحرير والمعاينة';
    for (const {input} of item.cells) input.disabled=busy;
  }
}
function choose(row) {
  if (busy) return;
  const index=current.rows.indexOf(row);
  if (index<0 || index===current.selected) return;
  element('paste-note').textContent='';
  current.selected=index;
  onSelect(row.cells);
}
// Read plain text from the paste event only. A block never replaces cue data,
// even if it is pasted into a row associated with the active layer.
function pasteBlock(event, column) {
  const raw=event.clipboardData?.getData('text/plain');
  if (!raw || !/[\t\r\n]/.test(raw)) return;
  event.preventDefault();
  if (busy) return;
  const note=element('paste-note');
  note.dataset.error='true';
  const fields=editing.fields;
  if (raw.length>maxRows*fields.length*252) {
    note.textContent='حجم البيانات أكبر من سعة الجدول. قسّم الصفوف ثم أعد اللصق.';
    return;
  }
  const lines=raw.replace(/\r\n?/g,'\n').replace(/\n$/,'').split('\n');
  if (lines.length+current.rows.length>maxRows) {
    note.textContent='لم تُضف صفوف. الحد الأقصى للجدول 100 صف.';
    return;
  }
  const rows=[];
  for (const line of lines) {
    const cells=line.split('\t');
    if (column+cells.length>fields.length) {
      note.textContent='لم تُضف صفوف. ابدأ من العمود الأول أو انسخ أعمدة أقل.';
      return;
    }
    const values=fields.map(()=>'');
    for (const [i,value] of cells.entries()) {
      if (value.length>250 || [...value].length>fields[column+i].maxLength ||
          /[\u0000-\u001f\u007f]/.test(value) || value.startsWith('"') && !value.endsWith('"')) {
        note.textContent='لم تُضف صفوف. راجع طول النص وفواصل الأسطر في الصف '+(rows.length+1)+'.';
        return;
      }
      values[column+i]=value;
    }
    rows.push({id:crypto.randomUUID(),values});
  }
  current.rows.splice(++current.selected,0,...rows);
  update(column);
  note.dataset.error='false';
  note.textContent='أُضيفت الصفوف محليًا بعد الصف المحدد. عددها '+rows.length+'.';
}
function render() {
  const grid=document.createElement('table');
  grid.setAttribute('aria-label','بيانات القالب');
  const head=grid.createTHead().insertRow();
  for (const text of ['#',...editing.fields.map(field=>field.label+(field.required?' *':''))]) {
    const th=document.createElement('th');
    th.scope='col';
    th.textContent=text;
    head.append(th);
  }
  const body=grid.createTBody();
  for (const [index,row] of current.rows.entries()) {
    row.tr=body.insertRow();
    const button=document.createElement('button');
    button.type='button';
    button.textContent=String(index+1);
    button.setAttribute('aria-label','اختيار الصف '+(index+1));
    button.onclick=()=>choose(row);
    row.tr.insertCell().append(button);
    row.pick=button;
    row.cells=editing.fields.map((field,i)=>{
      const cell=row.tr.insertCell();
      const input=document.createElement('input');
      input.type='text';
      input.dir='auto';
      input.required=field.required;
      input.placeholder=field.required?'مطلوب':'—';
      input.dataset.key=field.key;
      input.setAttribute('aria-label',field.label+(current.rows.length>1?' · الصف '+(index+1):''));
      input.autocomplete='off';
      input.value=row.values[i]??'';
      input.title=input.value;
      input.onpaste=event=>pasteBlock(event,i);
      input.onfocus=()=>{
        if (i===0) element('fields').scrollLeft=0;
        choose(row);
      };
      input.oninput=()=>{
        element('paste-note').textContent='';
        row.values[i]=input.value;
        if (current.rows[current.selected]===row) onSelect(row.cells);
        else choose(row);
      };
      input.onkeydown=event=>{
        if (event.isComposing || event.repeat) return;
        if (event.key==='Enter' || event.key==='ArrowDown' || event.key==='ArrowUp') {
          event.preventDefault();
          const dest=current.rows[index+(event.key==='ArrowUp' || event.shiftKey?-1:1)];
          if (dest) dest.cells[i].input.focus();
          else if (event.key==='Enter' && !event.shiftKey) insert(false,i);
        }
      };
      const error=document.createElement('small');
      error.id='row-error-'+index+'-'+i;
      input.setAttribute('aria-describedby',error.id);
      cell.append(input,error);
      return {input,error,field};
    });
  }
  element('fields').replaceChildren(grid);
  controls();
  return current.rows[current.selected].cells;
}
function update(focusColumn) {
  const inputs=render();
  onSelect(inputs);
  inputs[focusColumn]?.input.focus();
  inputs[focusColumn]?.input.select();
}
function insert(copy,column=0) {
  if (busy || current.rows.length>=maxRows) return;
  element('paste-note').textContent='';
  const values=copy ? current.rows[current.selected].values.slice() : editing.fields.map(()=>'');
  current.rows.splice(++current.selected,0,{id:crypto.randomUUID(),values});
  update(column);
}

// An edited local row can differ from the last confirmed output. Never use it
// as the source, and never replace an earlier draft or a sibling slot.
export function prepareRow() {
  if (preparationBlock(currentKey,editing)) return false;
  const active=activeRows.get(currentKey);
  const values=editing.fields.map(field=>active.values[field.key]??'');
  current.selected=current.rows.length;
  current.rows.push({id:crypto.randomUUID(),values});
  update(Math.max(0,editing.fields.findIndex(field=>field.key==='name')));
  return true;
}

export function openTable(key,source,values,select,prepareNext) {
  element('paste-note').textContent='';
  element('fields').scrollLeft=0;
  editing=source;
  currentKey=key;
  onSelect=select;
  current=tables.get(key);
  if (!current) {
    current={...(locations ? address(key) : {}),selected:0,rows:[{id:crypto.randomUUID(),values,original:true}]};
    tables.set(key,current);
  }
  if (locations) current.baseline=JSON.stringify(snapshot(current));
  if (!editing.fields.length) {
    element('fields').textContent='لا توجد حقول قابلة للتعديل في هذا القالب.';
    element('row-tools').hidden=true;
    return [];
  }
  element('row-tools').hidden=false;
  const prepare=element('row-prepare');
  if (prepare) prepare.onclick=()=>{
    if (!prepare.disabled) prepareNext?.(activeRows.get(currentKey));
  };
  element('row-add').onclick=()=>insert(false);
  element('row-copy').onclick=()=>insert(true);
  element('row-remove').onclick=()=>{
    if (element('row-remove').disabled) return;
    element('paste-note').textContent='';
    const index=current.selected;
    current.undo={index,row:current.rows.splice(index,1)[0]};
    current.selected--;
    update(0);
  };
  element('row-undo').onclick=()=>{
    if (!current.undo || element('row-undo').disabled) return;
    const {row,index}=current.undo;
    current.selected=Math.min(index,current.rows.length);
    current.rows.splice(current.selected,0,row);
    current.undo=null;
    update(0);
  };
  return render();
}

export function syncTable(inputs,locked) {
  busy=!!locked;
  if (!inputs.length) return;
  current.rows[current.selected].values=inputs.map(({input})=>{
    input.title=input.value;
    return input.value;
  });
  if (locations) {
    const next=JSON.stringify(snapshot(current));
    if (next!==current.baseline) {
      current.baseline=next;
      void persist(current);
    }
  }
  controls();
}
export const tableRow=()=>current?.rows[current.selected].id;
export const multiRow=()=>current?.rows.length>1;
export function markActiveRows(layers,waiting=false) {
  activeRows.clear();
  for (const layer of layers) {
    if (!layer.slots) activeRows.set(layer.index,{...layer,waiting});
    for (const [slotId,slot] of Object.entries(layer.slots??{})) {
      const key=JSON.stringify([layer.index,slotId,slot.stateId]);
      activeRows.set(key,{...layer,slotId,waiting,rowId:slot.rowId,values:slot.data});
    }
  }
  if (editing?.fields.length) controls();
}
