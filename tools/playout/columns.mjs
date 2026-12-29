import { t } from './language.mjs';

// Widths in CSS pixels. Title and controls remain usable even at the smallest size.
const minimum = { index:37, title:128, status:82, in:71, out:71, duration:71, end:108, times:104, actions:182 };
const maximum = 960;
const fields = Object.freeze(Object.keys(minimum));
const required = ['title','actions'];
export const defaultColumns = Object.freeze({order:fields,hidden:Object.freeze([]),widths:Object.freeze({})});

export function validateColumns(value) {
  const {order,hidden,widths}=value || {};
  if (!Array.isArray(order) || order.length!==fields.length || !fields.every(key=>order.includes(key)) ||
      !Array.isArray(hidden) || hidden.length>fields.length || new Set(hidden).size!==hidden.length ||
      hidden.some(key=>!fields.includes(key) || required.includes(key) || key==='times') ||
      !widths || typeof widths!=='object' || Array.isArray(widths)) return null;
  const sizes={};
  for (const [key,width] of Object.entries(widths)) {
    if (!fields.includes(key) || !Number.isInteger(width) || width<minimum[key] || width>maximum) return null;
    sizes[key]=width;
  }
  return {order:[...order],hidden:[...hidden],widths:sizes};
}

function labels() {
  return {index:t('رقم المادة'),title:t('المادة'),status:t('الحالة'),in:t('الدخول'),out:t('الخروج'),
    duration:t('المدة'),end:t('عند النهاية'),times:t('البدء والنهاية'),actions:t('إجراءات')};
}

export function setupColumns({grid,button,dialog,icon,saveLayout,say}) {
  const header=grid.tHead.rows[0];
  const heads=new Map([...header.cells].map(cell=>[cell.dataset.field,cell]));
  const source=[...heads.keys()];
  const root=document.documentElement;
  let columns=structuredClone(defaultColumns);
  const hidden=key=>key==='times' ? root.dataset.times==='hidden' : columns.hidden.includes(key);

  // Rows are rendered in source order. Move cells within each row, never the rows themselves.
  function arrange(row) {
    const cells=[...row.cells];
    if (cells.length!==source.length) return;
    const byKey=new Map();
    cells.forEach((cell,i)=>{
      if (!cell.dataset.field) cell.dataset.field=source[i];
      byKey.set(cell.dataset.field,cell);
    });
    columns.order.forEach((key,i)=>{
      const cell=byKey.get(key);
      cell.hidden=hidden(key);
      if (cell!==row.cells[i]) row.insertBefore(cell,row.cells[i]);
    });
  }
  function refresh() {
    for (const row of grid.tBodies[0].rows) arrange(row);
  }
  const autoWidth=key=>parseFloat(getComputedStyle(heads.get(key)).getPropertyValue('--field-width')) || minimum[key];
  const minWidth=key=>key==='times' || key==='actions' ? autoWidth(key) : minimum[key];
  function size() {
    let total=0;
    const widths=Object.fromEntries(source.map(key=>[key,autoWidth(key)]));
    for (const [key,th] of heads) {
      if (hidden(key)) continue;
      const automatic=widths[key];
      const min=key==='times' || key==='actions' ? automatic : minimum[key];
      const value=columns.widths[key];
      const width=value ? Math.max(value,min) : automatic;
      th.style.width=value ? width+'px' : '';
      const grip=th.querySelector('.columnGrip');
      grip.setAttribute('aria-valuemin',min);
      grip.setAttribute('aria-valuenow',width);
      total+=width;
    }
    grid.style.minWidth=total+'px';
    // The title fills remaining space unless its width was explicitly set.
    grid.style.width=columns.widths.title ? total+'px' : '';
  }
  function apply(settings,times) {
    columns=structuredClone(settings);
    root.dataset.times=times;
    arrange(header);
    refresh();
    size();
  }
  function resize(key,width) {
    if (width==null) delete columns.widths[key];
    else columns.widths[key]=Math.max(minWidth(key),Math.min(maximum,Math.round(width)));
    size();
  }
  for (const [key,th] of heads) {
    const grip=document.createElement('button');
    grip.type='button';
    grip.className='columnGrip';
    grip.setAttribute('role','separator');
    grip.setAttribute('aria-orientation','vertical');
    grip.setAttribute('aria-valuemax',maximum);
    th.append(grip);
    const direction=()=>root.dir==='rtl' ? -1 : 1;
    let drag;
    grip.onpointerdown=e=>{
      if (!e.isPrimary || e.button!==0) return;
      if (e.ctrlKey) return resize(key,null);
      drag={id:e.pointerId,x:e.clientX,width:th.getBoundingClientRect().width,before:columns.widths[key]};
      grip.setPointerCapture(e.pointerId);
    };
    grip.onpointermove=e=>{
      if (drag?.id!==e.pointerId) return;
      resize(key,drag.width+(e.clientX-drag.x)*direction());
      // With a flexible title the opposite edge may move. Keep the width under the pointer.
      grip.style.setProperty('--pointer',Math.max(28,Math.min(innerWidth-28,e.clientX))+'px');
      grip.dataset.width=columns.widths[key]+' px';
    };
    grip.onpointercancel=e=>{ if (drag?.id===e.pointerId) resize(key,drag.before); };
    grip.onlostpointercapture=()=>{drag=null;delete grip.dataset.width;};
    grip.ondblclick=()=>resize(key,null);
    grip.onkeydown=e=>{
      if (e.key==='Home') resize(key,null);
      else if (['ArrowLeft','ArrowRight'].includes(e.key))
        resize(key,th.offsetWidth+direction()*(e.key==='ArrowLeft' ? -8 : 8));
      else return;
      e.preventDefault();
      e.stopPropagation();
    };
  }
  function translate() {
    const names=labels();
    for (const [key,th] of heads) {
      const grip=th.querySelector('.columnGrip');
      grip.title=names[key]+' · '+t('اسحب لضبط العرض. نقرتان أو Ctrl مع النقر لاستعادته.');
      grip.setAttribute('aria-label',names[key]+' · '+t('عرض العمود بالبكسل'));
    }
  }
  translate();
  window.addEventListener('resize',size);
  button.onclick=()=>{
    const names=labels();
    const draft=structuredClone(columns);
    const prior=root.dataset.times;
    let times=prior;
    dialog(t('أعمدة القائمة'),'<form id="columnForm"><small>'+
      t('رتّب الأعمدة واضبط عرضها بالبكسل. اترك العرض فارغًا للضبط التلقائي.')+
      '</small><div id="columnRows"></div><div class="line"><button type="button" id="resetColumns">'+
      t('إعادة الضبط')+'</button><div class="spacer"></div><button type="button" id="storeColumns">'+
      t('حفظ في تخطيط…')+'</button><button class="primary" id="useColumns">'+t('تطبيق')+'</button></div></form>');
    const form=document.getElementById('columnForm');
    const rows=form.querySelector('#columnRows');
    const move=(n,label,i,disabled)=>'<button type="button" data-step="'+n+'" title="'+label+
      '" aria-label="'+label+' · '+names[draft.order[i]]+'" '+(disabled?'disabled':'')+'>'+
      icon(n<0?'ChevronUp':'ChevronDown')+'</button>';
    function render() {
      rows.innerHTML=draft.order.map((key,i)=>{
        const off=key==='times' ? times==='hidden' : draft.hidden.includes(key);
        return '<div class="columnRow" data-key="'+key+'"><label><input type="checkbox" '+
          (off?'':'checked ')+(required.includes(key)?'disabled':'')+'>'+names[key]+'</label>'+
          '<input type="number" dir="ltr" min="'+minWidth(key)+'" max="'+maximum+'" value="'+
          (draft.widths[key] ? Math.max(minWidth(key),draft.widths[key]) : '')+'" placeholder="'+t('تلقائي')+'" aria-label="'+names[key]+' · '+
          t('عرض العمود بالبكسل')+'" '+(off?'disabled':'')+'>'+
          move(-1,t('نقل لأعلى'),i,i===0)+move(1,t('نقل لأسفل'),i,i===draft.order.length-1)+'</div>';
      }).join('');
    }
    render();
    rows.onchange=e=>{
      if (e.target.type!=='checkbox') return;
      const row=e.target.closest('.columnRow'),key=row.dataset.key;
      const on=e.target.checked;
      row.querySelector('input[type=number]').disabled=!on;
      if (key==='times') times=on ? (prior==='hidden'?'auto':prior) : 'hidden';
      else if (on) draft.hidden=draft.hidden.filter(x=>x!==key);
      else draft.hidden.push(key);
    };
    rows.onclick=e=>{
      const control=e.target.closest('button[data-step]');
      if (!control) return;
      const row=control.closest('.columnRow');
      const i=draft.order.indexOf(row.dataset.key),j=i+Number(control.dataset.step);
      [draft.order[i],draft.order[j]]=[draft.order[j],draft.order[i]];
      rows.insertBefore(row,rows.children[j+(j>i?1:0)] || null);
      for (const item of rows.children) {
        item.querySelector('[data-step="-1"]').disabled=item===rows.firstElementChild;
        item.querySelector('[data-step="1"]').disabled=item===rows.lastElementChild;
      }
      (control.disabled ? row.querySelector('button:enabled') : control).focus();
    };
    form.querySelector('#resetColumns').onclick=()=>{
      Object.assign(draft,structuredClone(defaultColumns));
      times='auto';
      render();
    };
    function submit(save) {
      if (!form.reportValidity()) return;
      for (const row of rows.children) {
        const input=row.querySelector('input[type=number]');
        if (input.disabled || input.value===input.defaultValue) continue;
        if (input.value) draft.widths[row.dataset.key]=input.valueAsNumber;
        else delete draft.widths[row.dataset.key];
      }
      apply(draft,times);
      form.closest('dialog').close();
      if (save) saveLayout();
      else say(t('طُبّقت الأعمدة مؤقتًا. لحفظها استخدم تخطيطات الواجهة.'));
    }
    form.onsubmit=e=>{e.preventDefault();submit(false);};
    form.querySelector('#storeColumns').onclick=()=>submit(true);
  };
  return {apply,refresh,translate,size,get current(){return columns;}};
}
