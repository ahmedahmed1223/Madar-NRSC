import {
  createSceneRenderer, makeScene, normalizeScene, sceneBank, poseBounds,
  sceneCorners, scenePose, validSceneId,
} from './mixScene.mjs';
import { icons } from './icons.mjs';

const L=(ar,en)=>document.documentElement.lang==='en' ? en : ar;
const tag=(type,parent,text,cls)=>{
  const el=document.createElement(type);
  if(text!==undefined)el.textContent=text;
  if(cls)el.className=cls;
  parent.append(el);
  return el;
};
function button(parent,label,action,icon) {
  const el=tag('button',parent,icon?'':label,icon?'dve-icon':'');
  el.type='button';el.title=label;el.setAttribute('aria-label',label);
  if(icon) {
    // Only bundled Lucide paths are used here, never labels or user data.
    el.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[icon]+'</svg>';
  }
  el.onclick=action;
  return el;
}
function select(parent,name,options,value,action) {
  const el=tag('select',parent);
  el.setAttribute('aria-label',name);el.title=name;
  for(const [key,text] of options)el.add(new Option(text,key));
  el.value=value;
  el.onchange=()=>action(el.value);
  return el;
}

const point=(c,e)=>{
  const r=c.getBoundingClientRect();
  return {x:(e.clientX-r.left)*1920/r.width,y:(e.clientY-r.top)*1080/r.height};
};
function outline(ctx,pose) {
  ctx.beginPath();
  for(const {x,y} of sceneCorners(pose))ctx.lineTo(x,y);
  ctx.closePath();
}
const getStore=()=>{try{return window.localStorage;}catch { return null; }};
const sourceLabel=()=>L('قائمة البث','Playlist');
export function mountScenePanel(root,{onChange=()=>{},store=getStore(),scene}={}) {
  const bank=sceneBank(store),renderer=createSceneRenderer();
  const images=new Map();
  let draft=normalizeScene(scene)||makeScene(),selection=0,phase='hold',pane='frame';
  let sources=new Map(),drag=null,playing=false,raf=0,paintId=0,disposed=false;
  let screen,ctx,controls,rows,fields,status,bankSelect,nameField,layoutSelect,phases,playButton;
  let previous=null,accepted='',resetBank=false;
  const getScene=()=>normalizeScene(draft);
  const layer=()=>draft.layers[selection];
  const editable=()=>phase==='hold'?layer():(layer()[phase]||layer());
  const poseKey=p=>scenePose(p,draft,phase==='in'?0:Infinity,phase);
  const note=(text='',tone='')=>{status.textContent=text;status.dataset.tone=tone;};
  function draw(time,which) {
    if(disposed)return;
    if(time===undefined) {time=phase==='in'?0:Infinity;which=phase;}
    const lookup=id=>images.get(id)?.image;
    renderer.draw(ctx,draft,lookup,time,which);
    if(!playing){
      ctx.save();ctx.scale(screen.width/1920,screen.height/1080);
      outline(ctx,poseKey(layer()));
      ctx.strokeStyle='#001d26';ctx.lineWidth=9;ctx.stroke();
      ctx.strokeStyle='#5adee4';ctx.lineWidth=4;ctx.stroke();
      ctx.restore();
    }
  }
  const queuePaint=()=>{
    if(!disposed && !playing && !paintId)paintId=requestAnimationFrame(()=>{
      paintId=0;
      if(!playing && root.getClientRects().length)draw();
    });
  };
  function stopPreview() {
    if(!playing)return;
    cancelAnimationFrame(raf);
    playing=false;playButton?.setAttribute('aria-pressed','false');
  }
  function preview(){
    if(playing){stopPreview();draw();return;}
    playing=true;playButton.setAttribute('aria-pressed','true');
    const start=performance.now(),d=draft.durationMs,hold=600;
    const tick=()=>{
      const t=performance.now()-start;
      if(t>2*d+hold){stopPreview();draw();return;}
      const exiting=t>=d+hold;
      draw(exiting?t-d-hold:t,exiting?'out':'in');
      raf=requestAnimationFrame(tick);
    };
    tick();
  }
  function changed(){
    stopPreview();
    draft=getScene();
    previous=null;
    accepted='';
    resetBank=false;
    phases.querySelectorAll('[data-phase]').forEach(el=>el.toggleAttribute('data-set',!!layer()[el.dataset.phase]));
    note();
    draw();onChange(getScene());
  }
  function edit(patch){
    if(phase==='hold')Object.assign(layer(),patch);
    else layer()[phase]={...layer()[phase],...patch};
    changed();
  }
  function pick(which) {
    stopPreview();
    selection=which;
    previous=null;
    renderRows();renderFields();draw();
  }
  function renderRows(){
    rows.replaceChildren();
    const head=tag('div',rows,undefined,'dve-config');
    tag('span',head,L('طبقات المشهد','Scene layers')+'  '+draft.layers.length+'/4');
    const back=button(head,L('إلى الخلف','Move back'),()=>swap(-1),'ChevronDown');
    const front=button(head,L('إلى الأمام','Move forward'),()=>swap(1),'ChevronUp');
    back.disabled=selection===0;front.disabled=selection===draft.layers.length-1;
    button(head,L('إضافة نافذة','Add window'),()=>{
      if(draft.layers.length===4)return;
      const id=[...sources.keys()].find(k=>!draft.layers.some(l=>l.source===k))||'program';
      const item=makeScene('pip',['program',id]).layers[1];
      if(draft.layers.length===2)item.x=352;
      if(draft.layers.length===3)item.y=225;
      draft.layers.push(item);selection=draft.layers.length-1;
      changed();pick(selection);
    },'Plus').disabled=draft.layers.length===4;
    function swap(dir){
      const next=selection+dir;
      [draft.layers[next],draft.layers[selection]]=[layer(),draft.layers[next]];
      selection=next;changed();pick(next);
    }
    const choices=new Map([['program',sourceLabel()]]);
    for(const {id,label} of sources.values())choices.set(id,label);
    for(const {source} of draft.layers)if(!choices.has(source))choices.set(source,L('غير متصل','Offline')+' · '+source);
    for(let i=draft.layers.length-1;i>=0;i--) {
      const item=draft.layers[i],line=tag('div',rows,undefined,'dve-source');
      const choose=button(line,String(i+1),()=>pick(i));
      choose.setAttribute('aria-pressed',String(i===selection));choose.dataset.choose=i;
      choose.setAttribute('aria-label',L('تعديل النافذة ','Edit window ')+(i+1));
      const field=select(line,L('مصدر النافذة ','Window source ')+(i+1),choices,item.source,value=>{
        item.source=value;selection=i;changed();pick(i);
      });
      field.toggleAttribute('data-active',i===selection);
      field.toggleAttribute('data-offline',sources.get(item.source)?.ready===false || (!sources.has(item.source) && item.source!=='program'));
      button(line,L('إزالة النافذة ','Remove window ')+(i+1),()=>{
        draft.layers.splice(i,1);selection=Math.max(0,i-1);changed();pick(selection);
      },'X').disabled=draft.layers.length===1;
    }
  }
  function renderFields(){
    phases.querySelectorAll('[data-phase]').forEach(el=>{
      el.setAttribute('aria-pressed',String(el.dataset.phase===phase));
      el.toggleAttribute('data-set',!!layer()[el.dataset.phase]);
    });
    controls.querySelectorAll('[data-pane]').forEach(el=>el.setAttribute('aria-pressed',String(el.dataset.pane===pane)));
    fields.replaceChildren();fields.dataset.fields=pane;
    const makeLabel=label=>{
      const wrapper=tag('label',fields);
      tag('span',wrapper,label);
      return wrapper;
    };
    const input=(key,label,value,lo,hi,cb)=>{
      const el=tag('input',makeLabel(label));
      el.dataset.field=key;
      el.type=lo==null?'color':'number';
      if(lo!=null){el.min=lo;el.max=hi;el.step=1;}
      el.value=el.type==='number'?Math.round(value):value;
      el.oninput=()=>{
        if(el.value && el.validity.valid){
          value=el.type==='number'?el.valueAsNumber:el.value;
          cb(value);
        }
      };
      const validate=()=>{
        if(!el.value || !el.validity.valid){el.value=el.type==='number'?Math.round(value):value;}
      };
      el.onblur=validate;
      el.onkeydown=e=>{if(e.key==='Enter')el.blur();};
    };
    const choose=(key,label,value,choices,cb)=>{
      const el=select(makeLabel(label),label,choices,value,cb);
      el.dataset.field=key;
    };
    if(pane==='frame'){
      const coords={x:L('أفقي X','X centre'),y:L('عمودي Y','Y centre'),z:L('عمق Z','Z depth'),
        w:L('العرض','Width'),h:L('الارتفاع','Height'),opacity:L('عتامة %','Opacity %'),
        rx:L('دوران X°','Tilt X°'),ry:L('دوران Y°','Turn Y°'),rz:L('دوران Z°','Roll Z°')};
      for(const [k,label] of Object.entries(coords)){
        const [min,max]=poseBounds[k],scale=k==='opacity'?100:1;
        input(k,label,editable()[k]*scale,min*scale,max*scale,n=>edit({[k]:n/scale}));
      }
    }else if(pane==='crop'){
      const keys={left:L('يسار %','Left %'),right:L('يمين %','Right %'),top:L('أعلى %','Top %'),bottom:L('أسفل %','Bottom %')};
      const pair={left:'right',right:'left',top:'bottom',bottom:'top'};
      for(const [key,label] of Object.entries(keys)){
        input(key,label,layer()[key],0,95-layer()[pair[key]],n=>{
          layer()[key]=n;
          fields.querySelector('[data-field="'+pair[key]+'"]').max=95-n;
          changed();
        });
      }
      choose('fit',L('الملاءمة','Fit'),layer().fit,[
        ['cover',L('تعبئة','Fill')],['contain',L('احتواء','Fit')],['stretch',L('تمديد','Stretch')]],
        v=>{layer().fit=v;changed();});
      choose('mask',L('القناع','Mask'),layer().mask,[
        ['box',L('مستطيل','Rectangle')],['ellipse',L('بيضاوي','Ellipse')]],v=>{layer().mask=v;changed();});
    }else if(pane==='style'){
      input('border',L('عرض الحد','Border width'),layer().border,0,40,v=>{layer().border=v;changed();});
      input('color',L('لون الحد','Border colour'),layer().color,null,null,v=>{layer().color=v;changed();});
      input('corner',L('استدارة الزوايا','Corner radius'),layer().corner,0,540,v=>{layer().corner=v;changed();});
      input('shadow',L('الظل','Shadow'),layer().shadow,0,60,v=>{layer().shadow=v;changed();});
      input('background',L('خلفية المشهد','Scene background'),draft.background,null,null,v=>{draft.background=v;changed();});
    }else{
      input('duration',L('المدة بالإطارات','Frames per move'),draft.durationMs/40,1,250,v=>{draft.durationMs=40*v;changed();});
      choose('easing',L('منحنى الحركة','Easing'),draft.easing,[
        ['smooth',L('سلس','Smooth')],['linear',L('ثابت','Linear')],['easeIn',L('تسارع','Ease in')],['easeOut',L('تباطؤ','Ease out')]],
        v=>{draft.easing=v;changed();});
      const config=tag('div',fields,undefined,'dve-settings');
      tag('small',config,L('اختر دخول أو خروج ثم حرّك النافذة في المعاينة لضبط الحركة.','Select In or Out and drag the window in preview to set its pose.'));
      button(config,L('انزلاق','Slide'),()=>{
        const {x,w}=layer();
        layer().in={x:x<960?-w:1920+w};
        layer().out={x:x<960?1920+w:-w};
        changed();
      });
      button(config,L('اقتراب','Push in'),()=>{
        layer().in={z:-1800,opacity:0};layer().out={z:500,opacity:0};changed();
      });
      button(config,L('مسح الحركة','Clear moves'),()=>{
        delete layer().in;delete layer().out;changed();
      });
    }
  }

  function wireScreen(){
    screen.setAttribute('aria-label',L('معاينة المشهد. حرّك النافذة بالأسهم أو السحب.','Scene preview. Use arrow keys or drag to move a window.'));
    screen.tabIndex=0;
    screen.onpointerdown=e=>{
      if(e.button!==0 || !e.isPrimary)return;
      stopPreview();
      const origin=point(screen,e);
      let hit=-1;
      for(let i=draft.layers.length-1;i>=0;i--){
        outline(ctx,poseKey(draft.layers[i]));
        if(ctx.isPointInPath(origin.x,origin.y)){hit=i;break;}
      }
      if(hit===-1)return;
      pick(hit);
      const {x,y}=editable();
      drag={id:e.pointerId,x,y,origin};
      screen.setPointerCapture(e.pointerId);
    };
    screen.onpointermove=e=>{
      if(!drag || drag.id!==e.pointerId)return;
      const p=point(screen,e);
      edit({x:Math.round(drag.x+p.x-drag.origin.x),y:Math.round(drag.y+p.y-drag.origin.y)});
      if(pane==='frame')for(const k of ['x','y'])fields.querySelector('[data-field='+k+']').value=editable()[k];
    };
    screen.onlostpointercapture=screen.onpointercancel=screen.onpointerup=()=>{drag=null;};
    screen.onkeydown=e=>{
      const dir={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
      if(!dir)return;
      e.preventDefault();
      const {x,y}=editable(),step=e.shiftKey?10:1;
      edit({x:x+dir[0]*step,y:y+dir[1]*step});renderFields();
    };
  }
  function updateBank(){
    bankSelect.replaceChildren(new Option(L('المشاهد المحفوظة','Saved scenes'),''));
    for(const item of bank.list())bankSelect.add(new Option(item.name,item.name));
    bankSelect.value=draft.name;
    if(bankSelect.selectedIndex===-1)bankSelect.selectedIndex=0;
    root.querySelector('[data-dve=delete]').disabled=!bankSelect.value;
  }
  function setScene(next){
    const scene=normalizeScene(next);
    if(!scene || disposed)return false;
    stopPreview();draft=scene;previous=null;selection=0;phase='hold';drag=null;
    accepted='';resetBank=false;
    nameField.value=draft.name;layoutSelect.value='';
    updateBank();pick(0);note();onChange(getScene());
    return true;
  }
  function render(){
    if(disposed)return;
    stopPreview();drag=null;
    const pendingName=nameField?.value??draft.name;
    root.replaceChildren();
    const tools=tag('div',root,undefined,'dve-tools');
    tag('b',tools,L('المشاهد','Scenes'));
    layoutSelect=select(tools,L('تخطيط جديد للمعاينة','New preview layout'),[
      ['',L('اختر تخطيطًا','Layout')],['single',L('نافذة واحدة','Single')],
      ['duo',L('نافذتان','Two box')],['trio',L('ثلاث نوافذ','Three box')],
      ['quad',L('أربع نوافذ','Four box')],['pip',L('صورة داخل صورة','Picture in picture')]],'',value=>{
      if(!value)return;
      const ids=draft.layers.map(l=>l.source);
      for(const id of sources.keys())if(!ids.includes(id))ids.push(id);
      setScene(makeScene(value,ids));
      layoutSelect.value=value;
    });
    layoutSelect.dataset.dve='layout';
    bankSelect=select(tools,L('استدعاء مشهد','Recall scene'),[],'',value=>{
      if(value)setScene(bank.list().find(s=>s.name===value));
      else {draft.name='';nameField.value='';updateBank();accepted='';resetBank=false;}
    });
    bankSelect.dataset.dve='bank';
    nameField=tag('input',tools);nameField.maxLength=60;
    nameField.dataset.dve='name';nameField.dir='auto';nameField.value=pendingName;
    nameField.placeholder=L('اسم المشهد','Scene name');nameField.setAttribute('aria-label',nameField.placeholder);
    nameField.oninput=()=>{accepted='';resetBank=false;note();};
    const save=button(tools,L('حفظ','Save'),()=>{
      const name=normalizeScene({...draft,name:nameField.value}).name;
      if(!name){note(L('أدخل اسمًا للمشهد.','Enter a scene name.'),'warn');nameField.focus();return;}
      if(accepted!==name && bank.list().some(s=>s.name===name)){
        accepted=name;resetBank=false;
        note(L('اضغط حفظ ثانيةً لاستبدال المشهد.','Press Save again to replace this scene.'),'warn');return;
      }
      if(!bank.save(name,draft)){note(L('تعذّر حفظ المشهد محليًا. افحص مساحة التخزين أو احذف مشهدًا.','Cannot save locally. Check storage or remove a scene.'),'warn');return;}
      draft.name=name;nameField.value=name;updateBank();changed();
      note(L('أُضيف للمشاهد المحفوظة.','Added to saved scenes.'),'good');
    });
    save.dataset.dve='save';save.className='primary';
    const remove=button(tools,L('حذف المشهد المحفوظ','Delete saved scene'),()=>{
      if(!resetBank){accepted='';resetBank=true;note(L('اضغط الحذف ثانيةً لإزالة المشهد المحفوظ.','Press Delete again to remove this saved scene.'),'warn');return;}
      if(!bank.remove(bankSelect.value)){note(L('تعذّر حذف المشهد.','Could not remove this scene.'),'warn');return;}
      draft.name='';nameField.value='';updateBank();changed();
      note(L('حُذف المحفوظ وبقيت المعاينة.','Preset removed. Preview retained.'));
    },'Trash2');
    remove.dataset.dve='delete';updateBank();
    const main=tag('div',root,undefined,'dve-main');
    const monitor=tag('div',main);
    const frame=tag('div',monitor,undefined,'dve-screen');
    screen=tag('canvas',frame);screen.width=640;screen.height=360;
    ctx=screen.getContext('2d',{alpha:false});
    tag('small',frame,'PVW');
    wireScreen();
    phases=tag('div',monitor,undefined,'dve-bar');
    for(const [id,label] of [['in',L('دخول','In')],['hold',L('ثبات','Hold')],['out',L('خروج','Out')]]){
      const el=button(phases,label,()=>{phase=id;stopPreview();previous=null;renderFields();draw();});
      el.dataset.phase=id;
    }
    playButton=button(phases,L('تجربة الحركة','Preview movement'),preview,'Play');
    playButton.setAttribute('aria-pressed','false');
    button(phases,L('ملء الإطار أو استرجاع الحجم','Fill frame or restore size'),()=>{
      const next=previous;
      const snapshot=Object.fromEntries(Object.keys(poseBounds).map(k=>[k,editable()[k]]));
      edit(next||{x:960,y:540,z:0,w:1920,h:1080,rx:0,ry:0,rz:0,opacity:1});
      previous=next?null:snapshot;renderFields();
    },'Maximize');
    const middle=tag('div',main);
    rows=tag('div',middle);
    status=tag('div',middle,undefined,'dve-status');
    status.setAttribute('role','status');
    const inspector=tag('div',main);
    controls=tag('div',inspector,undefined,'dve-panes');
    for(const [id,label] of [['frame',L('موضع','Position')],['crop',L('قص','Crop')],['style',L('مظهر','Style')],['motion',L('حركة','Motion')]]){
      const el=button(controls,label,()=>{pane=id;renderFields();});
      el.dataset.pane=id;
    }
    fields=tag('div',inspector,undefined,'dve-fields');
    renderRows();renderFields();draw();
  }
  function setSources(list){
    if(disposed || !Array.isArray(list))return;
    const next=new Map();
    for(const entry of list){
      if(!entry || !validSceneId(entry.id))continue;
      const {id,ready,thumbnail}=entry;
      const label=String(entry.label||id).slice(0,160);
      next.set(id,{id,label,ready});
      if(typeof thumbnail==='string'){
        // Thumbnails remain local. Never request a URL typed into a source label.
        if(!draft.layers.some(l=>l.source===id) ||
           !/^data:image\/(?:png|jpeg|webp);base64,/i.test(thumbnail) || thumbnail.length>2_000_000){
          images.delete(id);continue;
        }
        const prior=images.get(id);
        if(prior?.uri===thumbnail || prior?.loading)continue;
        const image=new Image(),slot={uri:thumbnail,image:prior?.image,loading:true};
        images.set(id,slot);
        image.onload=()=>{if(images.get(id)===slot){slot.image=image;slot.loading=false;queuePaint();}};
        image.onerror=()=>{if(images.get(id)===slot)images.delete(id);};
        image.src=thumbnail;
      }else if(thumbnail && typeof thumbnail==='object')images.set(id,{image:thumbnail});
      else images.delete(id);
    }
    for(const id of images.keys())if(!next.has(id))images.delete(id);
    const same=sources.size===next.size && [...next.values()].every(v=>{
      const old=sources.get(v.id);
      return old && old.label===v.label && old.ready===v.ready;
    });
    sources=next;
    if(!same)renderRows();
    queuePaint();
  }
  const isolateKeys=event=>event.stopPropagation();
  root.addEventListener('keydown',isolateKeys);
  root.classList.add('mix-scene');
  render();
  return {
    getScene,setScene,setSources,refresh:render,
    dispose(){
      disposed=true;stopPreview();cancelAnimationFrame(paintId);renderer.dispose();
      root.removeEventListener('keydown',isolateKeys);
      root.classList.remove('mix-scene');root.replaceChildren();
      images.clear();sources.clear();
    },
  };
}
