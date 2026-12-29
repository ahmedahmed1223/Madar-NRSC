import { duration, loopIndex, loopLength, playable } from './model.mjs';
import { t } from './language.mjs';

const $=id=>document.getElementById(id);
const repeats=count=>count===0?'∞':String(count);
const passLabel=range=>range.pass+'/'+repeats(range.count);

// Only edit stable, consecutive runs. Changing the view never sends a CUE.
export function setupRanges({active,selectedRow,selectedBatch,clearBatch,stage,audit,
  option,dialog,problem,modal,command,say,choose,change,busy}) {
  function open(batch) {
    const list=active();
    const map=loopIndex(list);
    if (!map) return say(t('نطاق التكرار غير صالح. استعد نسخة سليمة من القائمة.'));
    const items=list.rows;
    const loops=list.loops || [];
    const index=r=>items.indexOf(r);
    const start=batch[0] || selectedRow() || items[0];
    const end=batch.at(-1) || items[index(start)+1];
    if (batch.length && index(end)-index(start)+1!==batch.length)
      return say(t('اختر صفوفًا متتالية للتكرار أو انقلها معًا أولًا.'));
    const existing=map.get(start.id)?.loop;
    const name=id=>{ const i=items.findIndex(r=>r.id===id);return (i+1)+' · '+items[i].title; };
    const choices=items.map((r,i)=>option(r.id,(i+1)+' · '+r.title)).join('');
    dialog(t('تكرار نطاق من المواد'),
      '<form class="form" id="loopForm"><label>'+t('نطاق التكرار')+
      '<select id="rangePreset">'+option('',t('نطاق جديد'))+
      loops.map(loop=>option(loop.id,name(loop.rowIds[0])+' – '+name(loop.rowIds.at(-1))+' × '+repeats(loop.count))).join('')+
      '</select></label><div class="line"><label>'+t('بداية النطاق')+'<select id="rangeStart">'+choices+
      '</select></label><label>'+t('نهاية النطاق')+'<select id="rangeEnd">'+choices+
      '</select></label></div><div class="line"><label>'+t('عدد الدورات شاملًا الأولى')+
      '<input id="rangeCount" dir="ltr" type="number" min="1" max="999" step="1" required></label>'+
      '<label class="loopCheck"><input type="checkbox" id="rangeInfinite">'+t('تكرار مستمر')+'</label></div>'+
      '<label>'+t('بعد آخر دورة')+'<select id="rangeAfter">'+option('hold',t('تثبيت آخر لقطة'))+
      option('next',t('التالي آليًا'))+'</select></label>'+
      '<output id="rangeSummary"></output><small>'+t('ابدأ من أول مادة. تتوالى مواد النطاق تلقائيًا، وتعود إعداداتها الأصلية عند فك التكرار.')+
      '</small><div class="line"><button type="button" id="unlinkRange" class="danger">'+t('فك التكرار')+
      '</button><div class="spacer"></div><button id="saveRange" class="primary">'+t('حفظ')+'</button></div></form>');
    const form=$('loopForm'), preset=$('rangePreset');
    const original=()=>loops.find(loop=>loop.id===preset.value);
    const id=crypto.randomUUID();
    function proposal() {
      const first=items.findIndex(r=>r.id===$('rangeStart').value);
      const last=items.findIndex(r=>r.id===$('rangeEnd').value);
      const count=$('rangeInfinite').checked ? 0 : $('rangeCount').valueAsNumber;
      const selected=items.slice(first,last+1);
      if (first<0 || selected.length<2 || selected.length>500)
        return {error:t('اختر من مادتين إلى 500 مادة متتالية بالترتيب.')};
      if (!selected.every(playable)) return {error:t('أكمل تجهيز مواد النطاق وفعّل المعطّل منها أولًا.')};
      if (!$('rangeInfinite').checked && (!Number.isInteger(count)||count<1||count>999))
        return {error:t('حدّد عدد الدورات من 1 إلى 999.')};
      const loop={id:original()?.id || id,rowIds:selected.map(r=>r.id),count,after:$('rangeAfter').value};
      const next=[...loops.filter(x=>x!==original()),loop];
      if (!loopIndex({...list,loops:next})) return {error:t('النطاق يتداخل مع تكرار موجود.')};
      const seconds=loopLength(loop,selected);
      return {next,first:loop.rowIds[0],label:t('الدورة')+' '+duration(seconds,true)+' · '+
        t('الإجمالي')+' '+(count ? duration(seconds*count,true) : '∞')};
    }
    function update() {
      $('rangeCount').disabled=$('rangeInfinite').checked;
      const {error,label}=proposal(), reserved=busy(list);
      $('rangeSummary').textContent=label || '';
      $('saveRange').disabled=reserved || !!error;
      $('unlinkRange').hidden=!original();
      $('unlinkRange').disabled=reserved;
      problem(reserved ? t('أوقف التشغيل والتجهيز والجدولة لهذه القائمة قبل تعديل نطاق التكرار.') : error || '');
    }
    function load() {
      const loop=original();
      $('rangeStart').value=loop?.rowIds[0] || start.id;
      $('rangeEnd').value=loop?.rowIds.at(-1) || end?.id || start.id;
      $('rangeCount').value=loop?.count || 2;
      $('rangeInfinite').checked=loop?.count===0;
      $('rangeAfter').value=loop?.after || 'hold';
      update();
    }
    function save(next,key) {
      if (busy(list) || list.rows!==items || (list.loops && list.loops!==loops))
        return problem(t('تغيّرت القائمة. أعد فتح نطاق التكرار.'));
      list.loops=next;
      const saved=next.find(loop=>loop.rowIds[0]===key);
      audit(saved?'range.save':'range.remove',key,{count:saved?.count});
      clearBatch();
      modal.close();
      change(list);
      choose(key,true);
    }
    preset.value=existing?.id || '';
    preset.onchange=load;
    form.oninput=update;
    form.onsubmit=e=>{
      e.preventDefault();
      const result=proposal();
      if (result.error) return problem(result.error);
      save(result.next,result.first);
    };
    $('unlinkRange').onclick=()=>{
      const loop=original();
      if (loop) save(loops.filter(x=>x!==loop),loop.rowIds[0]);
    };
    load();
  }
  $('loops').onclick=()=>open([]);
  $('makeLoop').onclick=()=>open(selectedBatch());
  let pressed;
  $('exitLoop').onpointerdown=()=>{pressed=stage().currentRange;};
  $('exitLoop').onclick=event=>{
    const range=stage().currentRange;
    if (!range || range.exiting || stage().taking ||
      (event.detail && (pressed?.id!==range.id || pressed.pass!==range.pass))) return;
    command({type:'exitRange',id:range.id,pass:range.pass});
  };
  return function renderLoopTools() {
    const list=active(), range=stage().currentRange;
    const current=range || stage().cueRange;
    const button=$('loops');
    button.disabled=list.rows.length<2;
    button.querySelector('span').textContent=current ? passLabel(current) : list.loops?.length || '';
    button.classList.toggle('inRange',!!current);
    $('exitLoop').hidden=!range;
    $('exitLoop').disabled=!!range && (stage().taking || range.exiting || range.pass===range.count);
    $('exitLoop').textContent=range?.exiting ? t('خروج قريب') : t('إنهاء التكرار');
  };
}
