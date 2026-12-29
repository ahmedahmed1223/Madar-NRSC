import {t} from './language.mjs';
import {duration} from './model.mjs';

const $=id=>document.getElementById(id);
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const tick=.04;
const decimal=n=>Math.round(n*1000)/1000;
function stamp(n) {
  const ms=Math.round(n*1000);
  return duration(Math.floor(ms/1000))+'.'+String(ms%1000).padStart(3,'0');
}

// The monitor is a separate muted decoder. Only the Apply button below can
// send a program command. A live trim never edits a future or saved cut.
export function setupTrim({preview,selected,stage,blocked,save,send,icon,say,onTrim=()=>{}}) {
  const panel=$('trimPanel'), rail=$('cutRail'), scrub=$('scrub');
  const fields=[$('cutIn'),$('cutOut')];
  const handles=[$('cutHandleIn'),$('cutHandleOut')];
  const drafts=new WeakMap();
  let edit, drag, request, timer, animation;
  function invalid() {
    const s=stage(), e=edit;
    if (e.item!==selected() || e.item.src!==e.src || e.item.duration!==e.total)
      return 'تغيّرت المادة. افتح القص مجددًا.';
    if (!e.live && (blocked(e.item) || e.item.inSec!==e.original[0] || e.item.outSec!==e.original[1]))
      return 'المادة محجوزة أو تغيّرت. افتح القص مجددًا.';
    if (e.live && (s.currentId!==e.item.id || s.studioTake!==e.take || s.currentOut!==e.original[1]))
      return 'تغيّر التشغيل. افتح قصّ الهواء مجددًا.';
    if (e.live && (!s.mayTrimLive || s.taking)) return 'تعديل الخروج غير متاح الآن.';
    const [a,b]=e.points;
    if (!Number.isFinite(a) || !Number.isFinite(b) || a<0 || b>e.total || b-a<tick-1e-8)
      return 'راجع ترتيب النقاط وطول الملف.';
    if (e.live && Math.min(e.original[1],b)-s.position<.5)
      return 'اترك نصف ثانية على الأقل قبل الخروج.';
    return '';
  }
  function refresh() {
    if (!edit) return;
    const reason=invalid();
    const mode=edit.live;
    $('cutMode').textContent=mode?t('الهواء · خروج هذه المرة فقط'):t('قصّ المعاينة');
    $('cutNotice').textContent=t(request?'بانتظار تأكيد المحرّك':reason || edit.error || '');
    $('cutNotice').title=$('cutNotice').textContent;
    $('cutApply').textContent=mode?t('تطبيق على الهواء'):t('حفظ القص');
    $('cutApply').disabled=!!reason || !!request || edit.points.every((n,i)=>n===edit.original[i]);
    for (const field of [fields[0],handles[0],$('cutSetIn')]) field.disabled=mode || !!request;
    for (const field of [fields[1],handles[1],$('cutSetOut'),$('cutReset'),$('cutCancel')]) field.disabled=!!request;
    $('cutAir').hidden=!mode || stage().studioTake!==edit.take;
    if (!$('cutAir').hidden) $('cutAir').style.left=percent(stage().position);
  }
  function percent(value) {
    return clamp((value-edit.left)*edit.zoom/edit.total*100,0,100)+'%';
  }
  function slider(node,value) {
    node.style.left=percent(value);
    node.setAttribute('aria-valuenow',decimal(value));
    node.setAttribute('aria-valuetext',stamp(value));
  }
  function paint() {
    if (!edit) return;
    const [a,b]=edit.points;
    const valid=Number.isFinite(a) && Number.isFinite(b) && a>=0 && b>a && b<=edit.total;
    $('cutLength').textContent=valid?stamp(b-a):'—';
    $('pvDuration').textContent=valid?duration(b-a,true):'—';
    if (valid) {
      $('cutSpan').style.left=percent(a);
      $('cutSpan').style.right=(100-parseFloat(percent(b)))+'%';
      [a,b].forEach((v,i)=>{
        slider(handles[i],v);
        handles[i].title=stamp(v);
      });
    }
    refresh();
  }
  function position(time) {
    if (!edit) return;
    edit.time=clamp(time,0,edit.total);
    if (!drag && (time<edit.left || time>edit.left+edit.total/edit.zoom)) centerZoom();
    slider($('cutHead'),edit.time);
    $('cutPosition').textContent=stamp(edit.time);
    scrub.value=edit.time;
    $('pvTime').textContent=duration(Math.max(0,edit.time-edit.points[0]),true);
  }
  function centerZoom() {
    const width=edit.total/edit.zoom;
    edit.left=clamp(edit.time-width/2,0,edit.total-width);
    $('cutZoom').textContent=edit.zoom+'×';
    paint();
  }
  function seek(time) {
    if (!edit || !Number.isFinite(time)) return;
    preview.pause();
    position(time);
    preview.currentTime=edit.time;
  }
  function mark(i,value,fromField=false) {
    if (!edit || request || (i===0 && edit.live)) return;
    const [a,b]=edit.points;
    if (!fromField) {
      if (!Number.isFinite(value)) return;
      value=clamp(decimal(value),i && Number.isFinite(a)?a+tick:0,!i && Number.isFinite(b)?b-tick:edit.total);
      fields[i].value=String(decimal(value));
    }
    edit.error='';
    edit.points[i]=value;
    if (Number.isFinite(value) && value>=0 && value<=edit.total) seek(value);
    paint();
  }
  function playback() {
    if (!edit) return;
    if (!preview.paused) return preview.pause();
    const [a,b]=edit.points;
    if (!(a>=0 && b>a && b<=edit.total)) return;
    if (edit.time<a || edit.time>=b-.005) seek(a);
    preview.play().catch(()=>say(t('تعذّرت قراءة الملف.')));
  }
  function tickPreview() {
    if (!edit) return;
    const stop=edit.points[1];
    if (!preview.paused && preview.currentTime>=stop) seek(stop);
    else position(preview.currentTime);
  }
  function close(restore=true,keep=false) {
    if (!edit || (request && !keep)) return;
    const e=edit;
    if (keep && !e.live && e.points.every(Number.isFinite)) drafts.set(e.item,e);
    else drafts.delete(e.item);
    edit=drag=null;
    panel.hidden=true;
    onTrim(null);
    $('trim').setAttribute('aria-expanded','false');
    cancelAnimationFrame(animation);
    preview.pause();
    preview.playbackRate=1;
    if (restore && selected()===e.item) {
      scrub.min=e.item.inSec;
      scrub.max=e.item.outSec;
      const time=clamp(e.before,e.item.inSec,e.item.outSec);
      preview.currentTime=time;
      scrub.value=time;
      $('pvTime').textContent=duration(time-e.item.inSec,true);
      $('pvDuration').textContent=duration(e.item.outSec-e.item.inSec,true);
    }
  }
  function open(item,live=false) {
    if (request || item!==selected()) return;
    if (edit) close(false,true);
    const s=stage();
    const original=live?[s.currentIn ?? item.inSec,s.currentOut]:[item.inSec,item.outSec];
    const saved=!live && drafts.get(item);
    const points=saved && saved.src===item.src && original.every((v,i)=>v===saved.original[i])?saved.points:original.slice();
    edit={item,live,original,points,total:item.duration,src:item.src,take:s.studioTake,
      time:0,before:preview.currentTime,left:0,zoom:1};
    panel.hidden=false;
    onTrim(item);
    panel.dataset.live=String(live);
    $('trim').setAttribute('aria-expanded','true');
    $('cutName').textContent=item.title;
    $('cutName').title=item.title;
    for (const handle of [...handles,$('cutHead')]) {
      handle.setAttribute('aria-valuemin',0);
      handle.setAttribute('aria-valuemax',edit.total);
    }
    fields.forEach((field,i)=>{field.max=edit.total;field.value=points[i];});
    scrub.min=0;
    scrub.max=edit.total;
    $('cutRate').value='1';
    preview.playbackRate=1;
    seek(live?s.position:preview.currentTime);
    centerZoom();
    $('cutHead').focus({preventScroll:true});
  }
  function received(s) {
    if (request && s.trimResult?.requestId===request.id) {
      const ok=s.trimResult.ok;
      clearTimeout(timer);
      request=null;
      if (ok) {
        close();
        say(t('أكّد المحرّك تعديل الخروج لهذا التشغيل فقط.'));
      } else if (edit) edit.error='لم يُطبّق القص. راجع توقيت الهواء.';
      else say(t('لم يُطبّق القص. راجع توقيت الهواء.'));
    }
    refresh();
  }
  function failed(id) {
    if (id!==request?.id) return;
    clearTimeout(timer);
    request=null;
    if (edit) edit.error='لم يصل تأكيد القص. راجع توقيت الهواء.';
    else say(t('لم يصل تأكيد القص. راجع توقيت الهواء.'));
    refresh();
  }
  $('cutApply').onclick=async()=>{
    if (!edit || request || invalid() || $('cutApply').disabled) return;
    const {item,live,points,original,take}=edit;
    if (!live) {
      close(false);
      save(item,...points);
      return;
    }
    const id=crypto.randomUUID();
    request={id};
    refresh();
    timer=setTimeout(()=>failed(id),4500);
    try {
      if (!await send({type:'trimLive',id:item.id,take,expectedOut:original[1],outSec:points[1],requestId:id})) failed(id);
    } catch { failed(id); }
  };
  $('cutZoom').onclick=()=>{
    edit.zoom=edit.zoom===1?4:edit.zoom===4?16:1;
    centerZoom();
    position(edit.time);
  };
  $('cutReset').onclick=()=>{
    edit.points=edit.original.slice();
    edit.error='';
    fields.forEach((field,i)=>field.value=edit.points[i]);
    seek(edit.live?stage().position:edit.points[0]);
    paint();
  };
  $('cutCancel').onclick=()=>close();
  $('cutSetIn').onclick=()=>mark(0,edit.time);
  $('cutSetOut').onclick=()=>mark(1,edit.time);
  fields.forEach((field,i)=>field.oninput=()=>mark(i,field.valueAsNumber,true));
  for (const [key,amount] of [['Back',-5],['Fwd',5],['Next',tick],['Prev',-tick]])
    $('cut'+key).onclick=()=>seek(decimal(edit.time+amount));
  $('cutPlay').onclick=playback;
  $('cutRate').onchange=e=>{preview.playbackRate=Number(e.target.value);};
  preview.addEventListener('play',()=>{
    if (!edit) return;
    $('cutPlay').innerHTML=icon('Pause');
    cancelAnimationFrame(animation);
    const loop=()=>{
      if (!edit || preview.paused) return;
      tickPreview();
      animation=requestAnimationFrame(loop);
    };
    loop();
  });
  preview.addEventListener('pause',()=>{$('cutPlay').innerHTML=icon('Play');});
  function move(e) {
    if (e.pointerId!==drag?.id || !edit) return;
    const box=rail.getBoundingClientRect();
    const time=edit.left+clamp((e.clientX-box.left-drag.delta)/box.width,0,1)*edit.total/edit.zoom;
    if (drag.index<0) seek(time);
    else mark(drag.index,time);
  }
  rail.onpointerdown=e=>{
    if (!edit || request || e.button!==0 || drag) return;
    const i=handles.indexOf(e.target.closest('button'));
    if (i===0 && edit.live) return;
    const box=i<0?null:handles[i].getBoundingClientRect();
    drag={id:e.pointerId,index:i,delta:box?e.clientX-box.left-box.width/2:0};
    rail.setPointerCapture(e.pointerId);
    if (!box) move(e);
    (handles[i] || $('cutHead')).focus({preventScroll:true});
  };
  rail.onpointermove=move;
  rail.onlostpointercapture=()=>{drag=null;};
  function key(e) {
    if (!edit || e.ctrlKey || e.altKey || e.metaKey) return false;
    if (e.code==='Escape') {close();return true;}
    if (e.target.closest('input,textarea,select,[contenteditable]')) return false;
    if (e.code==='Space' && e.target.closest('button:not(#cutPlay)')) return false;
    const i=handles.indexOf(e.target);
    switch (e.code) {
      case 'ArrowLeft':case 'ArrowRight': {
        const step=(e.code==='ArrowLeft'?-1:1)*(e.shiftKey?1:tick);
        if (i>=0) mark(i,edit.points[i]+step);
        else seek(decimal(edit.time+step));
        return true;
      }
      case 'Space': if (!e.repeat) playback();return true;
      case 'KeyI':mark(0,edit.time);return true;
      case 'KeyO':mark(1,edit.time);return true;
      case 'KeyK':preview.pause();return true;
      case 'KeyJ':seek(edit.time-5);return true;
      case 'KeyL':{
        const rate=$('cutRate');
        if (preview.paused) playback();
        else { rate.selectedIndex=Math.min(rate.options.length-1,rate.selectedIndex+1);rate.onchange({target:rate}); }
        return true;
      }
    }
    return false;
  }
  return {open,received,key,playback,seek,tickPreview,refresh,
    active:()=>!!edit, leave:(restore=false)=>close(restore,true), pending:()=>!!request};
}
