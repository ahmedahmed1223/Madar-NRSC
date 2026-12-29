import {cut,transition,durations} from './mixTransition.mjs';
import {makeScene,sceneSources} from './mixScene.mjs';
import {mountScenePanel} from './mixScenePanel.mjs';
import {createAudioPanel} from './mixAudioPanel.mjs';
import {mountLiveInputs} from './liveInputPanel.mjs';

const $=id=>document.getElementById(id);
const txt=(ar,en)=>document.documentElement.lang==='en'?en:ar;
const option=(val,title)=>'<option value="'+val+'">'+title+'</option>';
const kinds=()=>option('cut', 'CUT')+option('dissolve','Dissolve')+option('dip',txt('عبر الأسود','Dip to black'));
function controls(parent,fx) {
  parent.innerHTML='<label>'+txt('الصورة','Video')+'<select data-key="kind">'+kinds()+'</select></label>'+
    '<label>'+txt('إطارات','Frames')+'<input data-key="frames" min="1" max="125" type="number" dir="ltr"></label>'+
    '<label>'+txt('الصوت','Audio')+'<select data-key="audio">'+option('link',txt('يتبع الصورة','Linked'))+option('cut','CUT')+
    option('dissolve','Crossfade')+option('dip',txt('خفض ورفع','Dip'))+'</select></label>'+
    '<label>'+txt('إطارات الصوت','Audio frames')+'<input data-key="audioFrames" min="1" max="125" type="number" dir="ltr"></label>'+
    '<bdi class="durationFx digits"></bdi>';
  const fields=Object.fromEntries([...parent.querySelectorAll('[data-key]')].map(el=>[el.dataset.key,el]));
  const read=()=>transition({kind:fields.kind.value,frames:fields.frames.valueAsNumber,
    audio:fields.audio.value,audioFrames:fields.audioFrames.valueAsNumber});
  function update(){
    fields.frames.disabled=fields.kind.value==='cut';
    fields.audioFrames.disabled=['cut','link'].includes(fields.audio.value);
    const value=read();
    parent.querySelector('bdi').textContent=value?(durations(value).totalMs/1000).toFixed(2)+' s':'—';
  }
  for(const [key,field] of Object.entries(fields)){field.value=fx[key];field.oninput=update;}
  update();return read;
}

export function mountMixPanel({api,stage,dialog,modal,say,training,problem,rows,active,blocked,change,sceneStore,selectedRow,audioStore}){
  let sceneEditor, inputs, audio, read, page='basic', opened=false, snapshot, faderRevision, inputKeys='';
  const tool=$('transitionTool');
  function selection(){
    const picked=rows(), setting=picked[0]?.transition;
    const busy=!picked.length || picked.some(blocked);
    tool.disabled=busy;
    tool.title=txt('نقلة المادة الداخلة','Incoming transition');
    tool.setAttribute('aria-label',tool.title);
    tool.textContent=picked.length>1?'FX ×'+picked.length:setting?.kind==='dip'?'DIP':setting?.kind==='dissolve'?'MIX':setting?'AF':'CUT';
    tool.classList.toggle('setFx',!!setting);
  }
  tool.onclick=()=>{
    const picked=rows(), list=active();
    if(!picked.length||picked.some(blocked))return;
    dialog(txt('نقلة المادة الداخلة','Incoming transition'),
      '<div class="fxFields" id="itemFx"></div><p id="fxHint"></p>'+
      '<button id="fxApply" class="primary">'+txt('تطبيق على المحدد','Apply to selection')+' ('+picked.length+')</button>');
    const readFx=controls($('itemFx'),transition(picked[0].transition)||cut);
    $('fxHint').textContent=txt('25 إطارًا في الثانية. يُخصم التداخل من زمن القائمة عند الانتقال المتتابع.','25 fps. Overlap reduces the duration of a continuous sequence.');
    $('fxApply').onclick=()=>{
      const fx=readFx();
      if(!fx)return problem(txt('اختر من 1 إلى 125 إطارًا.','Choose 1 to 125 frames.'));
      if(active()!==list || picked.some(r=>blocked(r)||!list.rows.includes(r)))
        return problem(txt('تغيّر التحديد أو أصبحت مادة محمية.','Selection changed or an item is now reserved.'));
      const duration=durations(fx).totalMs;
      if(duration && picked.some(r=>{
        const at=list.rows.indexOf(r);
        const prev=list.rows.slice(0,at).reverse().find(item=>!item.disabled);
        return [r,prev].some(row=>row && (row.outSec-row.inSec)*500+.001<duration);
      }))return problem(txt('المدّة تتجاوز نصف إحدى المادتين. اختر نقلة أقصر.','Reduce the transition to half the shorter item or less.'));
      for(const row of picked){if(!duration)delete row.transition;else row.transition={...fx};}
      change(list);modal.close();
    };
  };
  const send=async cmd=>{
    if(!await api.command(cmd)){say(txt('لم ينفذ المحرك الأمر.','Engine command declined.'));return false;}
    return true;
  };
  const tabs=$('mixTabs'), bar=document.createElement('section');
  bar.id='mixAction';tabs.after(bar);
  const pages={scenes:$('mixScenes'),audio:$('mixChannels'),inputs:$('mixInputs')};
  function strings(){
    tabs.innerHTML=['basic','inputs','scenes','audio'].map((key,index)=>
      '<button type="button" data-page="'+key+'">'+[txt('المواد والجرافيك','Media & CG'),txt('مصادر مباشرة','Live inputs'),
      txt('المشاهد والانتقال','Scenes & DVE'),txt('مازج الصوت','Audio mixer')][index]+'</button>').join('')+
      '<bdi id="mixTally"></bdi><button type="button" id="mixBack">'+txt('عودة للقائمة','Return to playlist')+'</button>';
    $('mixBack').onclick=()=>take(null,true);
    const prev=read?.();
    bar.innerHTML='<div class="fxFields"></div><label>'+txt('عند الانقطاع','On loss')+'<select id="fallbackFx"></select></label>'+
      '<button id="cutScene">CUT</button><button id="autoScene">AUTO</button>'+
      '<button id="linkScene"></button><input type="range" min="0" max="100" value="0" step="1" dir="ltr" aria-label="T-Bar" id="sceneLever">';
    read=controls(bar.querySelector('.fxFields'),prev||{...cut,kind:'dissolve'});
    inputKeys='';
    $('linkScene').onclick=()=>{
      const row=selectedRow(),scene=sceneEditor.getScene();
      if(!row||blocked(row))return;
      if(row.scene) delete row.scene;
      else if(!sceneSources(scene).includes('program'))return say(txt('أضف مادة القائمة إلى المشهد أولًا.','Include the playlist layer in the scene.'));
      else row.scene=scene;
      change(active());buttons(stage());
    };
    const drive=value=>stage().mixer?.manual
      ? send({type:'sceneFader',revision:stage().mixer.revision,value})
      : take(sceneEditor.getScene(),!value);
    $('cutScene').onclick=()=>drive(0);
    $('autoScene').onclick=()=>drive(1);
    $('sceneLever').oninput=async e=>{
      const value=e.target.valueAsNumber/100;
      const current=stage().mixer;
      if(!current)return;
      if(!current.manual && faderRevision!==current.revision){
        if(!value || !read() || read().kind==='cut'){e.target.value=0;return;}
        faderRevision=current.revision;
        if(!await take(sceneEditor.getScene(),false,true)){faderRevision=null;return;}
      }
      await send({type:'sceneFader',revision:current.revision,value});
      if(value===0||value===1)faderRevision=null;
    };
    sceneEditor?.refresh();
    display(page);selection();
  }
  function take(scene,hard,manual=false){
    const fx=hard?cut:read();
    const state=stage().mixer;
    if(!state || !fx || state.moving)return false;
    const fallback=scene?$('fallbackFx').value:'';
    if (scene && !sceneSources(scene).every(id=>id==='program'?stage().currentId:state.sources[id]?.ready)){
      say(txt('جهّز مصادر المشهد قبل النقل.','Prepare scene sources before taking.'));return false;
    }
    return send({type:'sceneTake',revision:state.revision,scene,transition:fx,manual,fallback});
  }
  function display(key) {
    page=key;
    for(const el of tabs.querySelectorAll('button[data-page]'))el.setAttribute('aria-pressed',String(el.dataset.page===page));
    for(const el of $('mix').querySelectorAll(':scope > div'))el.hidden=page!=='basic';
    for(const [id,el] of Object.entries(pages))el.hidden=id!==page;
    bar.hidden=key!=='scenes';
    if (!opened)return;
    if (key==='scenes'&&!sceneEditor)sceneEditor=mountScenePanel(pages.scenes,{store:sceneStore,onChange:()=>buttons(stage())});
    if (key==='audio'&&!audio)audio=createAudioPanel({root:pages.audio,send,say,store:audioStore});
    if (key==='audio'&&!stage().audioDesk)void send({type:'audioDesk',op:'init'});
    if (key==='inputs'&&!inputs)inputs=mountLiveInputs(pages.inputs,{
      request:input=>api.liveInput?.(input)??Promise.resolve({ok:false}),training,
      isProtected:id=>!!stage().mixer?.protectedIds.includes(id),onChange:()=>{},
      onSelect:id=>{display('scenes');sceneEditor.setScene(makeScene('single',[id]));}
    });
    update(stage());
  }
  function buttons(s){
    const mix=s.mixer;
    if(!mix)return;
    $('mixBack').disabled=!mix.owned||mix.moving;
    $('mixTally').textContent=mix.lost?txt('إشارة مفقودة','Signal lost'):mix.moving?txt('جارٍ الانتقال','Transitioning'):
      mix.owned?('PGM · '+(mix.active||txt('مشهد','Scene'))):txt('القائمة تتحكم بالهواء','Playlist controls PGM');
    $('mixTally').classList.toggle('owned',mix.owned||mix.lost);
    if(!sceneEditor||page!=='scenes')return;
    const link=$('linkScene'),row=selectedRow();
    link.textContent=row?.scene?txt('فك الربط','Unlink'):txt('ربط بالصف','Link to row');
    link.title=row?.title||txt('اختر مادة','Choose an item');
    link.disabled=!row||blocked(row);
    const ready=sceneSources(sceneEditor.getScene()).every(id=>id==='program'?s.currentId:mix.sources[id]?.ready);
    const busy=!mix.manual && (!!s.taking||!!s.transitionActive||mix.moving||!ready);
    $('cutScene').disabled=$('autoScene').disabled=busy;
    const from=mix.manual?txt('إلغاء','Undo'):'CUT', to=mix.manual?txt('إكمال','Finish'):'AUTO';
    if($('cutScene').textContent!==from)$('cutScene').textContent=from;
    if($('autoScene').textContent!==to)$('autoScene').textContent=to;
    pages.scenes.inert=!!mix.moving;
    const lever=$('sceneLever');
    lever.disabled=busy;
    if(document.activeElement!==lever && !lever.matches(':active'))lever.value=Math.round((mix.progress||0)*100);
  }
  function update(s){
    if(!opened)return;
    const mix=s.mixer;
    if(page==='audio')audio?.update(s.audioDesk);
    if(!mix)return;
    if (page==='inputs') inputs?.update(mix.sources);
    if (page==='scenes') {
      const src=[{id:'program',label:txt('قائمة التشغيل','Playlist'),thumbnail:mix.program||s.thumbnail,ready:!!s.currentId},
        ...Object.values(mix.sources).map(v=>({id:v.id,label:v.name,ready:v.ready,thumbnail:v.thumbnail}))];
      sceneEditor?.setSources(src);
      const key=src.map(v=>v.id+v.label).join('|');
      if(inputKeys!==key){
        const select=$('fallbackFx'),prev=select.value;
        select.replaceChildren(new Option(txt('تثبيت الصورة','Freeze'),''),...src.map(v=>new Option(v.label,v.id)));
        if(src.some(v=>v.id===prev))select.value=prev;
        inputKeys=key;
      }
    }
    buttons(s);
  }
  tabs.onclick=e=>{if(e.target.dataset.page)display(e.target.dataset.page);};
  strings();
  return {selection,update,language:strings,show:visible=>{opened=visible;if(visible)display(page);}};
}
