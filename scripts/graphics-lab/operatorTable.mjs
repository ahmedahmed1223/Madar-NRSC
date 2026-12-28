// Per-window data rows. No edits here ever invoke the output channel.
const element=id=>document.getElementById(id);
const tables=new Map();
let current, editing, onSelect, busy=false, activeRows=new Set();
const maxRows=100;
function controls() {
  if (!current) return;
  const row=current.rows[current.selected];
  const locked=busy || !editing.fields.length;
  element('row-add').disabled=element('row-copy').disabled=locked || current.rows.length>=maxRows;
  element('row-remove').disabled=locked || row.original || activeRows.has(row.id);
  element('row-undo').hidden=!current.undo;
  element('row-undo').disabled=locked || current.rows.length>=maxRows;
  element('row-count').textContent=editing.fields.length ? 'الصف '+(current.selected+1)+' من '+current.rows.length : '';
  for (const item of current.rows) {
    const active=activeRows.has(item.id);
    item.tr.classList.toggle('is-active',active);
    item.tr.setAttribute('aria-selected',String(item===row));
    item.pick.disabled=busy;
    item.pick.title=active?'هذا الصف في الخرج':'اختيار للتحرير والمعاينة';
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

export function openTable(key,source,values,select) {
  element('paste-note').textContent='';
  element('fields').scrollLeft=0;
  editing=source;
  onSelect=select;
  current=tables.get(key);
  if (!current) {
    current={selected:0,rows:[{id:crypto.randomUUID(),values,original:true}]};
    tables.set(key,current);
  }
  if (!editing.fields.length) {
    element('fields').textContent='لا توجد حقول قابلة للتعديل في هذا القالب.';
    element('row-tools').hidden=true;
    return [];
  }
  element('row-tools').hidden=false;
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
  controls();
}
export const tableRow=()=>current?.rows[current.selected].id;
export const multiRow=()=>current?.rows.length>1;
export function markActiveRows(layers) {
  activeRows=new Set(layers.flatMap(layer=>[layer.rowId,...Object.values(layer.slots??{}).map(slot=>slot.rowId)]).filter(Boolean));
  if (editing?.fields.length) controls();
}
