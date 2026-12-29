// The desk sends only explicit operator changes. Never synchronise a stale
// snapshot back to the engine after a panel, tab or language change.
const groups=['reports','music','hosts','guests'];
const presets=['bypass','news','interview','program'];
const copy={
  main:['المادة','Playlist'],bed:['الخلفية','Bed'],mic:['الميكروفون','Mic'],
  hosts:['المذيعون','Hosts'],guests:['المراسلون','Guests'],reports:['التقارير','Reports'],music:['الموسيقى','Music'],
  afv:['يتبع الصورة','Follow video'],on:['مفتوح','Always on'],off:['مغلق','Off'],
  channels:['القنوات','Channels'],groups:['المجموعات','Groups'],routing:['المخارج','Routing'],
  bypass:['دون معالجة','Bypass'],news:['أخبار','News'],interview:['حوار','Interview'],program:['برامج','Program'],
  master:['معالجة الخرج','Mastering'],level:['المستوى','Level'],monitor:['السماعات','Headphones'],
  pfl:['اسمع القناة وحدها قبل المنزلق، دون تغيير الهواء','Solo before fader, monitor only'],
  mute:['كتم','Mute'],duck:['خفض الموسيقى عند الكلام','Duck under speech'],
  addMic:['توصيل الميكروفون','Connect mic'],dropMic:['فصل الميكروفون','Disconnect mic'],
  micWait:['جارٍ التوصيل','Connecting'],micHint:['يبدأ الميكروفون مغلقًا. افتحه عند الجاهزية.','Mic starts off. Switch it on when ready.'],
  refresh:['تحديث الأجهزة','Refresh devices'],none:['غير موصول','Not routed'],system:['الافتراضي','Default'],
  group:['المجموعة','Group'],mode:['حالة القناة','Mode'],processing:['إعداد القناة','Channel settings'],
  target:['الهدف','Target'],autoLevel:['تسوية تدريجية','Auto level'],ceiling:['حد العينة','Peak ceiling'],
  measured:['جهارة آخر ٣ ثوانٍ بعد المعالجة','Post-processing short-term loudness over 3 seconds'],
  gain:['الكسب','Gain'],delay:['تأخير الصوت','Input delay'],pan:['التوزيع','Pan'],
  bass:['منخفض','Bass'],treble:['مرتفع','Treble'],hp:['مرشّح القطع المنخفض','High-pass'],
  ratio:['نسبة الضغط','Ratio'],threshold:['عتبة الضغط','Threshold'],deess:['تخفيف الصفير','De-ess'],
  close:['رجوع للقنوات','Back to channels'],return:['عودة دون صوته','Mix-minus'],
  auxiliary:['إرسال مستقل','Send to AUX'],peak:['قبل المنزلق وبعده','Pre / post fader'],
  outputsHint:['اختر منفذًا مستقلًا لكل ضيف. مخرج AUX يجمع القنوات المحددة فقط.','Use a dedicated device per guest. AUX carries only selected channels.'],
  micIssue:['تعذّر فتح الميكروفون. راجع الجهاز وإذن الصوت.','Check the mic device and audio permission.'],
  processor:['المعالجة غير متاحة. تحقّق من تشغيل المحرك بتردد 48 kHz.','Processing unavailable. Check the 48 kHz engine.'],
  device:['تعذّر توصيل المخرج. حدّث الأجهزة واختر منفذًا منفصلًا.','Refresh devices and choose an available dedicated output.'],
  rejected:['لم يقبل المحرك أمر الصوت. تحقق من الاتصال ووضع التدريب.','Audio command declined. Check connection and training mode.'],
  names:['إعدادات محفوظة','Presets'],saved:['حُفظت إعدادات المعالجة على هذا الجهاز.','Processing saved on this device.'],
  save:['حفظ الإعداد','Save preset'],recall:['تطبيق المحفوظ','Recall preset'],
  unavailable:['تعذّر حفظ الإعداد على هذا الجهاز.','Could not save settings on this device.'],
  sample:['الحد للعينات. الصفر يوقف المحدّد.','Sample peak ceiling. Zero disables limiting.'],
  muted:['السماعات مكتومة','Monitor muted'],post:['البرنامج','Program'],open:['قيد التشغيل','Active'],
};
const text=(el,s)=>{if(el.textContent!==s) el.textContent=s;};
const element=(tag,cls,label='')=>{
  const el=document.createElement(tag);
  if(cls) el.className=cls;
  if(label) text(el,label);
  return el;
};
const decimals=(number,digits=1)=>Number.isFinite(number)?number.toFixed(digits):'—';
const db=v=>v<=-60?'−∞':decimals(v)+' dB';
const pct=v=>Math.round(v*100)+'%';
const savedKey='playout.audio.settings.v1';

const defaultStore=()=>{try{return globalThis.localStorage;}catch{return undefined;}};
export function createAudioPanel({root,send,say=()=>{},store=defaultStore()}) {
  root.classList.add('mix-audio');
  let language=0,lastSignature='',page='channels',selected='',snapshot;
  let stored,preferredMic='',pendingFrame=0;
  const queued=new Map(),changes=new Map(),readers=[];
  const tr=key=>copy[key]?.[language]??key;
  const label=c=>c.id.startsWith('live-') ? c.label||c.id : tr(c.id);
  const tag=(op,key='',id='')=>[op,key,id].join('.');
  const hint=(el,value)=>{el.title=value;el.setAttribute('aria-label',value);return el;};
  const watch=callback=>readers.push(callback);
  const button=(title,action,cls='')=>{
    const el=element('button',cls,title);el.type='button';el.onclick=action;
    return el;
  };
  const selectedState=(el,yes)=>{
    const value=String(!!yes);
    if(el.getAttribute('aria-pressed')!==value) el.setAttribute('aria-pressed',value);
  };
  try {
    const raw=store?.getItem(savedKey);
    if(typeof raw==='string' && raw.length<=128) {
      const {preset,target,ceiling,autoLevel}=JSON.parse(raw);
      // Persist only processing. No microphone, AFV, sends, devices, PFL or
      // monitor settings may be recalled from a file or another workstation.
      if(presets.includes(preset) && Number.isFinite(target) && target>=-30 && target<=-12 &&
         Number.isFinite(ceiling) && ceiling>=-12 && ceiling<=0 && typeof autoLevel==='boolean')
        stored={preset,autoLevel,target,ceiling};
    }
  } catch { /* Disabled local storage does not block operation. */ }

  function dispatch(data) {
    Promise.resolve(send({type:'audioDesk',...data})).then(
      ok=>{if(ok===false)say(tr('rejected'));},()=>say(tr('rejected')),
    );
  }
  function flush() {
    if(pendingFrame) cancelAnimationFrame(pendingFrame);
    pendingFrame=0;
    for(const cmd of queued.values()) dispatch(cmd);
    queued.clear();
  }
  function updateValue(op,key,id,value,drag=false) {
    const k=tag(op,key,id);
    changes.set(k,{value,expires:performance.now()+600});
    const cmd={op,key,id,value};
    if(drag) {
      queued.set(k,cmd);
      if(!pendingFrame) pendingFrame=requestAnimationFrame(flush);
    } else {
      queued.delete(k);dispatch(cmd);
    }
  }
  function read(op,key,id='') {
    const value=op==='master'?snapshot?.settings[key]:op==='group'?snapshot?.buses[id]:
      op==='sink'?snapshot?.speakers[id]||'':snapshot?.channels.find(c=>c.id===id)?.[key];
    const k=tag(op,key,id), local=changes.get(k);
    if(local && value!==local.value && performance.now()<local.expires) return local.value;
    changes.delete(k);
    return value;
  }
  function slider(name,op,key,id,min,max,step,format,initial=0) {
    const field=element('div','ma-control'), input=hint(element('input'),name);
    const value=element('b','ma-value');
    input.type='range';input.min=min;input.max=max;input.step=step;input.dir='ltr';
    const show=v=>{
      if(+input.value!==v) input.value=v;
      const pretty=format(v);text(value,pretty);
      if(input.getAttribute('aria-valuetext')!==pretty) input.setAttribute('aria-valuetext',pretty);
    };
    show(initial);
    input.oninput=()=>{show(+input.value);updateValue(op,key,id,+input.value,true);};
    input.onchange=flush;
    input.ondblclick=()=>{show(initial);updateValue(op,key,id,initial);};
    field.append(input,value);
    watch(()=>show(read(op,key,id)??initial));
    return field;
  }
  function picker(name,entries,select) {
    const el=hint(element('select'),name);
    for(const entry of entries) {
      const [id,title]=Array.isArray(entry)?entry:[entry,tr(entry)];
      el.add(new Option(title,id));
    }
    el.onchange=()=>select(el.value);
    return el;
  }
  function options(name,entries,op,key,id='') {
    const el=picker(name,entries,v=>updateValue(op,key,id,v));
    watch(()=>{
      const value=read(op,key,id);
      if(value!=null && el.value!==value) el.value=value;
      if(op==='sink') el.disabled=snapshot?.routed.includes(id);
    });
    return el;
  }
  function toggle(name,op,key,id='',cls='') {
    const el=button(name,()=>{updateValue(op,key,id,!read(op,key,id));draw();},cls);
    watch(()=>selectedState(el,read(op,key,id)));
    return el;
  }
  function meter(title,values) {
    const block=hint(element('div','ma-meter'),title);
    const segments=[];
    for(let i=0;i<values().length;i++) {
      const rail=element('div'),bar=element('i');
      rail.append(bar);segments.push(bar);block.append(rail);
    }
    watch(()=>values().forEach((level,i)=>{
      const clip=Math.round(100-Math.min(1,Math.max(0,1+level/60))*100);
      const mask='inset(0 '+clip+'% 0 0)';
      if(segments[i].style.clipPath!==mask) segments[i].style.clipPath=mask;
    }));
    return block;
  }
  const field=(key,control)=>{
    const item=element('div','ma-field');item.append(element('span','',tr(key)),control);return item;
  };
  function show(next,source='') {
    flush();page=next;selected=source;
    rebuild();
  }
  function micButton() {
    const el=button('',()=>dispatch({op:'mic',enabled:!(snapshot?.mic||snapshot?.openingMic),id:preferredMic}),'ma-mic');
    el.title=tr('micHint');
    watch(()=>{
      text(el,tr(snapshot?.openingMic?'micWait':snapshot?.mic?'dropMic':'addMic'));
      selectedState(el,snapshot?.mic||snapshot?.openingMic);
    });
    return el;
  }
  function header() {
    const head=element('div','ma-head');
    for(const name of ['channels','groups','routing','master']) {
      const el=button(tr(name),()=>show(name),'ma-view');
      selectedState(el,page===name);
      head.append(el);
    }
    const monitor=toggle(tr('monitor'),'master','monitorMute','','ma-cut');
    watch(()=>{
      const muted=read('master','monitorMute');
      text(monitor,tr(muted?'muted':'monitor'));
      hint(monitor,tr(muted?'muted':'mute')+' · '+tr('monitor'));
    });
    const master=element('b','ma-pgm');
    const reading=()=>snapshot?.pfl?snapshot.monitorLevel:snapshot?.level;
    watch(()=>text(master,(snapshot?.pfl?'PFL':'PGM')+' '+db(reading()??-100)));
    head.append(element('div','ma-spacer'),micButton(),master,
      meter('PGM / PFL',()=>[reading()??-100]),monitor,
      slider(tr('monitor'),'master','monitor','',0,1,.01,pct,1));
    return head;
  }
  function channels(content) {
    for(const input of snapshot?.channels??[{id:'main'},{id:'bed'}]) {
      const id=input.id, name=label(input),ch=()=>snapshot?.channels.find(c=>c.id===id);
      const row=element('div','ma-row');
      const title=hint(button(name,()=>show('channel',id),'ma-name'),tr('processing')+' · '+name);
      watch(()=>row.classList.toggle('ma-on',!!ch()?.active));
      const afv=id==='mic' ? ['afv',language?'Follow list':'يتبع القائمة'] : 'afv';
      const mode=options(tr('mode')+' · '+name,id==='bed'?['on','off']:[afv,'on','off'],'channel','mode',id);
      const mute=hint(toggle(tr('mute'),'channel','mute',id,'ma-cut'),tr('mute')+' · '+name);
      const pfl=hint(button('PFL',()=>dispatch({op:'pfl',id:snapshot?.pfl===id?'':id}),'ma-pfl'),tr('pfl')+' · '+name);
      watch(()=>selectedState(pfl,snapshot?.pfl===id));
      row.append(title,mode,meter(tr('peak')+' · '+name,()=>[ch()?.before??-100,ch()?.after??-100]),
        slider(tr('level')+' · '+name,'channel','db',id,-60,6,.5,db),
        mute,pfl,options(tr('group')+' · '+name,groups,'channel','group',id),
        hint(button('EQ',()=>show('channel',id),'ma-eq'),tr('processing')+' · '+name));
      content.append(row);
    }
  }
  function channel(content) {
    const id=selected,current=snapshot?.channels.find(c=>c.id===id);
    const title=element('div','ma-sub');
    title.append(button(tr('close'),()=>show('channels')),element('strong','',label(current??{id})));
    content.append(title);
    const tray=element('div','ma-grid');
    for(const [key,name,min,max,step,format,initial] of [
      ['trim','gain',-18,18,.5,db],['pan','pan',-1,1,.01,v=>v===0?'C':(v<0?'L ':'R ')+pct(Math.abs(v))],
      ['delay','delay',0,500,1,v=>v+' ms'],['hp','hp',0,220,5,v=>v===0?'Off':v+' Hz'],
      ['bass','bass',-12,12,.5,db],['treble','treble',-12,12,.5,db],
      ['threshold','threshold',-60,0,1,db,-18],['ratio','ratio',1,10,.1,v=>decimals(v)+'∶1',1],
      ['deess','deess',0,1,.01,pct],
    ]) tray.append(field(name,slider(tr(name),'channel',key,id,min,max,step,format,initial)));
    content.append(tray);
  }
  function groupControls(content) {
    const tray=element('div','ma-grid');
    for(const group of groups)
      tray.append(field(group,slider(tr(group),'group','',group,-60,6,.5,db)));
    const duck=toggle(tr('duck'),'master','duck');
    watch(()=>duck.classList.toggle('ma-duck',!!snapshot?.ducking));
    tray.append(duck);content.append(tray);
  }
  function routing(content) {
    const sub=element('div','ma-sub');
    const devices=(items=[])=>items.map((d,i)=>[d.id,d.label||String(i+1)]);
    const mic=picker(tr('mic'),[['',tr('system')],...devices(snapshot?.microphones)],id=>{preferredMic=id;});
    if(preferredMic && !snapshot?.microphones.some(d=>d.id===preferredMic)) preferredMic='';
    mic.value=preferredMic;
    watch(()=>{mic.disabled=!!snapshot?.mic||!!snapshot?.openingMic;});
    sub.append(button(tr('refresh'),()=>dispatch({op:'refresh'})),element('span','',tr('mic')),mic,
      element('span','ma-info',tr('outputsHint')));
    content.append(sub);
    const choices=[['',tr('none')],...devices(snapshot?.devices)];
    const tray=element('div','ma-grid');
    tray.append(field('AUX',options('AUX',choices,'sink','','aux')));
    for(const c of snapshot?.channels??[]) {
      const row=element('div','ma-send'),name=label(c);
      row.append(element('span','',name),hint(toggle('AUX','channel','aux',c.id),tr('auxiliary')+' · '+name));
      if(c.id.startsWith('live-')||c.id==='mic')
        row.append(field('return',options(tr('return')+' · '+name,choices,'sink','',c.id)));
      tray.append(row);
    }
    content.append(tray);
  }
  function mastering(content) {
    const tray=element('div','ma-grid');
    const gain=element('b','ma-reading');
    gain.title=tr('measured');
    watch(()=>text(gain,snapshot?.dsp?decimals(snapshot.lufs)+' LUFS · '+decimals(snapshot.gain)+' dB':tr('bypass')));
    const ceiling=field('ceiling',slider(tr('ceiling'),'master','ceiling','',-12,0,.5,v=>v===0?'Off':db(v)));
    ceiling.title=tr('sample');
    tray.append(field('names',options(tr('names'),presets,'master','preset')),
      field('gain',slider(tr('gain'),'master','db','',-24,6,.5,db)),ceiling,
      toggle(tr('autoLevel'),'master','autoLevel'),
      field('target',slider(tr('target'),'master','target','',-30,-12,1,v=>v+' LUFS',-23)),gain);
    const recall=button(tr('recall'),()=>{
      if(!stored) return;
      for(const [key,value] of Object.entries(stored)) updateValue('master',key,'',value);
    });
    recall.disabled=!stored;
    const save=button(tr('save'),()=>{
      const {preset,autoLevel,target,ceiling}=snapshot?.settings??{};
      if(!preset) return;
      try {
        const next={preset,autoLevel,target,ceiling};
        if(!store || store.setItem(savedKey,JSON.stringify(next))===false) throw new Error();
        stored=next;
        recall.disabled=false;say(tr('saved'));
      } catch {say(tr('unavailable'));}
    });
    watch(()=>{save.disabled=!snapshot;});
    const buttons=element('div','ma-sub');
    buttons.append(save,recall);content.append(tray,buttons);
  }
  function draw() {
    for(const render of readers) render();
  }
  function rebuild() {
    readers.length=0;
    const content=element('div','ma-body'), error=element('div','ma-alert');
    error.setAttribute('role','status');
    const head=header();
    ({channels,groups:groupControls,channel,master:mastering,routing})[page](content);
    watch(()=>{
      error.hidden=!snapshot?.alert;
      text(error,snapshot?.alert?tr(snapshot.alert==='mic'?'micIssue':snapshot.alert):'');
    });
    root.replaceChildren(head,error,content);
    draw();
  }
  function update(state) {
    snapshot=state;
    if(page==='channel'&&!state?.channels.some(c=>c.id===selected)) page='channels';
    language=document.documentElement.lang==='en'?1:0;
    const signature=language+'|'+(state?.generation??0)+'|'+
      (page==='routing'?JSON.stringify([state?.devices,state?.microphones]):'');
    if(signature!==lastSignature) {lastSignature=signature;rebuild();}
    else if(root.isConnected && !root.hidden) draw();
  }
  update();
  return {update,dispose:()=>{if(pendingFrame)cancelAnimationFrame(pendingFrame);root.replaceChildren();}};
}
