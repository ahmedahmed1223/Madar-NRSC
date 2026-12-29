import {frameRect,playable,validScale} from './model.mjs';
import {t} from './language.mjs';

const $=id=>document.getElementById(id);
const original=row=>({
  scaleMode:row && validScale(row) && row.scaleMode || 'fit',
  scalePercent:row && validScale(row) && row.scalePercent || 100,
});

export function setupFraming({selected,blocked,preview,still,save,changed,say,beforeEdit,toggle}) {
  const panel=$('framePanel'), button=$('frameTool'), mode=$('scaleMode');
  const amount=$('scaleAmount'), slider=$('scaleSlider'), size=$('scaleSize');
  const frame=$('previewFrame');
  const drafts=new WeakMap();
  let edit=null;
  const settings=()=>edit?.values ?? original(selected());
  const available=r=>playable(r) && ['video','image'].includes(r.kind);
  const invalid=r=>!available(r) || blocked(r);
  function paint() {
    const r=selected(), el=r?.kind==='image'?still:preview;
    const box=frameRect(el.videoWidth || el.naturalWidth,el.videoHeight || el.naturalHeight,settings());
    if (box && available(r)) {
      el.style.left=box.x/19.2+'%';
      el.style.top=box.y/10.8+'%';
      el.style.width=box.w/19.2+'%';
      el.style.height=box.h/10.8+'%';
      el.style.objectFit='fill';
      size.textContent=Math.round(box.w)+' × '+Math.round(box.h);
    } else {
      el.removeAttribute('style');
      size.textContent='—';
    }
    changed();
  }
  function refresh() {
    const row=selected(), locked=invalid(row);
    button.disabled=locked && !edit;
    button.title=available(row) && locked?t('لا يمكن تحجيم مادة على الهواء أو محجوزة للتشغيل.'):t('تحجيم المادة');
    button.classList.toggle('adjusted',available(row) && (original(row).scaleMode!=='fit' || original(row).scalePercent!==100));
    $('scaleSave').disabled=!edit || locked || row!==edit.row || edit.src!==row?.src || !amount.validity.valid;
  }
  function update() {
    if (!edit) return;
    if (amount.validity.valid) {
      edit.values={scaleMode:mode.value,scalePercent:amount.valueAsNumber};
      slider.value=amount.value;
      paint();
    }
    refresh();
  }
  function set(values) {
    mode.value=values.scaleMode;
    amount.value=String(values.scalePercent);
    update();
  }
  function close(keep=false) {
    if (edit && keep) drafts.set(edit.row,edit);
    if (edit && !keep) drafts.delete(edit.row);
    edit=null;
    panel.hidden=true;
    button.setAttribute('aria-expanded','false');
    paint();
    refresh();
    toggle();
  }
  button.onclick=()=>{
    if (edit) return close(true);
    const row=selected();
    if (invalid(row) || !beforeEdit()) return;
    const draft=drafts.get(row);
    edit={row,src:row.src};
    panel.hidden=false;
    button.setAttribute('aria-expanded','true');
    set(draft?.src===row.src && draft?.values || original(row));
    toggle();
    mode.focus({preventScroll:true});
  };
  slider.oninput=()=>{ amount.value=slider.value;update(); };
  amount.oninput=mode.onchange=update;
  $('scaleReset').onclick=()=>set(original());
  $('scaleCancel').onclick=()=>close();
  panel.onkeydown=e=>{
    if (e.key==='Escape') {e.preventDefault();close();button.focus();}
  };
  panel.onsubmit=e=>{
    e.preventDefault();
    refresh();
    if (!edit || $('scaleSave').disabled || !validScale(edit.values)) return;
    const {row,values}=edit;
    if (values.scaleMode==='fit') delete row.scaleMode;
    else row.scaleMode=values.scaleMode;
    if (values.scalePercent===100) delete row.scalePercent;
    else row.scalePercent=values.scalePercent;
    close();
    save(row);
    say(t('حُفظ التحجيم لهذه المادة فقط.'));
  };
  preview.addEventListener('loadedmetadata',paint);
  preview.addEventListener('resize',paint);
  still.addEventListener('load',paint);
  return {settings,refresh,paint,active:()=>!!edit,leave:()=>{if(edit)close(true);}};
}
