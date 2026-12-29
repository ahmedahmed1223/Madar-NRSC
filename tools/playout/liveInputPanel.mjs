import { icons } from './icons.mjs';

const messages={
  invalid:['راجع اسم المصدر وعنوانه وإعدادات الاتصال.','Check the source name, address and link settings.'],
  disabled:['الإدخال المباشر غير متاح في التدريب.','Live inputs are disabled during training.'],
  ndi:['تحقّق من تثبيت NDI Tools ومكوّن الاستقبال.','Check NDI Tools and the receiver component.'],
  ffmpeg:['ثبّت FFmpeg من متطلبات البرنامج أولًا.','Install FFmpeg from prerequisites first.'],
  duplicate:['الاسم أو المصدر مستخدم بالفعل.','That name or input is already in use.'],
  protected:['المصدر مستخدم في الهواء أو كبديل.','Input in use on air or on standby.'],
  limit:['الحدّ ثمانية مصادر مباشرة. افصل مصدرًا أولًا.','Eight live inputs in use. Disconnect one first.'],
  missing:['المصدر غير موجود. حدّث القائمة.','Input unavailable. Refresh the list.'],
  busy:['تعذّر الاتصال بالمحرك. أعد المحاولة.','Engine unavailable. Please retry.'],
  empty:['لم يُعثر على مصادر. اكتب الاسم الكامل أو أعد البحث.','No sources found. Enter an exact name or retry.'],
};
const states={
  connecting:['جارٍ الاتصال','Connecting'],ready:['جاهز','Ready'],stalled:['صورة متوقفة','Stalled'],
  retry:['انقطع الاتصال','Disconnected'],reconnecting:['إعادة الاتصال','Reconnecting'],
};
const english=()=>document.documentElement.lang==='en';
const L=(ar,en)=>english()?en:ar;
const T=pair=>L(...pair);

export function mountLiveInputs(container,{request,onChange=()=>{},isProtected=()=>false,
    onSelect=()=>{},training=false}={}) {
  let pending=false,currentType='',report={},language=english(),timer;
  let references=[],fields=[],controls=[];
  const rows=new Map();
  container.classList.add('input-bank');
  const node=(type,parent,cls='')=>{
    const el=document.createElement(type);
    if(cls)el.className=cls;
    parent.append(el);
    return el;
  };
  function label(el,ar,en,attr='textContent'){
    const set=()=>{el[attr]=L(ar,en)};
    references.push(set);set();
  }
  function button(parent,icon,ar,en,handler,compact=false){
    const el=node('button',parent);
    el.type='button';
    // Trusted, bundled Lucide glyphs only. All source labels are text nodes.
    el.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons[icon]+'</svg>';
    label(el,ar,en,'title');label(el,ar,en,'ariaLabel');
    if(!compact)label(node('span',el),ar,en);
    el.onclick=handler;
    controls.push(el);
    return el;
  }
  const header=node('div',container,'input-bank-head');
  label(node('strong',header),'المصادر المباشرة','Live inputs');
  const count=node('span',header,'input-count');
  const add=button(header,'Plus','إضافة مصدر','Add input',()=>{
    form.hidden=!form.hidden;
    add.setAttribute('aria-expanded',String(!form.hidden));
    if(!form.hidden)kind.focus();else reset();
  });
  add.setAttribute('aria-expanded','false');
  const form=node('form',container,'input-bank-form');
  form.hidden=true;
  form.autocomplete='off';
  const message=node('div',container,'input-bank-warning');
  message.setAttribute('role','status');
  function warn(reason){
    clearTimeout(timer);
    message.textContent=reason?T(messages[reason]??messages.busy):'';
    if(reason)timer=setTimeout(()=>{message.textContent=''},12000);
  }
  function field(key,type,ar,en,opts={}){
    const wrap=node('label',form,type==='checkbox'?'input-check':'input-entry');
    if(opts.wide)wrap.classList.add('input-wide');
    const caption=node('span',wrap);
    label(caption,ar,en);
    const el=node(type==='select'?'select':'input',wrap);
    if(type!=='select')el.type=type;
    if(type==='checkbox')wrap.prepend(el);
    if(opts.placeholder)el.placeholder=opts.placeholder;
    if(opts.max)el.maxLength=opts.max;
    if(opts.ltr)el.dir='ltr';
    el.autocomplete=type==='password'?'new-password':'off';
    el.name=key;el.spellcheck=false;
    if(opts.required)el.required=true;
    for(const [value,arabic,english] of opts.values??[]){
      const option=node('option',el);option.value=value;
      label(option,arabic,english);
    }
    fields.push({wrap,el,visible:opts.visible});
    return el;
  }
  const kind=field('type','select','المدخل','Input',{values:[
    ['ndi','NDI','NDI'],['srt','SRT','SRT'],['rtmp','RTMP / RTMPS','RTMP / RTMPS'],
    ['web','صفحة ويب','Web graphic'],['youtube','مرجع YouTube','YouTube reference'],
  ]});
  const name=field('name','text','اسم المصدر','Label',{required:true,max:60,visible:type=>type!=='youtube'});
  const network=type=>type==='srt'||type==='rtmp';
  const mode=field('mode','select','الاتصال','Connection',{visible:network,values:[
    ['caller','الاتصال بمصدر','Pull / Caller'],['listener','استقبال إرسال','Listen'],
  ]});
  const address=field('url','text','العنوان','Address',{required:true,max:1800,ltr:true,wide:true,visible:type=>type!=='ndi'});
  const ndi=field('source','text','اسم NDI الكامل','Full NDI name',{required:true,ltr:true,max:250,placeholder:'STUDIO (CAM 1)',visible:t=>t==='ndi'});
  const options=node('datalist',form);
  options.id='ndi-'+crypto.randomUUID();
  ndi.setAttribute('list',options.id);
  const discover=button(form,'RefreshCw','بحث في الشبكة','Find NDI',async()=>{
    const result=await invoke({action:'discover'});
    if(!result)return;
    options.replaceChildren();
    for(const name of result.names){const option=node('option',options);option.value=name}
    if(result.names.length===1)ndi.value=result.names[0];
    if(result.names.length===0)warn('empty');
    else {
      picker.replaceChildren();
      picker.add(new Option(L('اختر من الشبكة','Select NDI source'),''));
      for(const name of result.names)picker.add(new Option(name,name));
      refresh();
      picker.focus();
    }
  });
  const picker=field('picker','select','المصادر المكتشفة','Discovered sources',{visible:type=>type==='ndi'&&picker.options.length>1,wide:true});
  picker.onchange=()=>{if(picker.value)ndi.value=picker.value};
  const latency=field('latency','number','التأخير بالمللي ثانية','Latency (ms)',{required:true,ltr:true,visible:t=>t==='srt'});
  latency.min=20;latency.max=5000;latency.defaultValue='140';
  const secret=field('secret','password','مفتاح SRT اختياري','SRT passphrase (optional)',{max:79,ltr:true,visible:t=>t==='srt'});
  secret.minLength=10;
  const streamId=field('streamId','password','معرّف البث اختياري','Stream ID (optional)',{max:160,ltr:true,visible:t=>t==='srt'&&mode.value==='caller'});
  const local=field('local','select','واجهة الاستقبال','Listen interface',{visible:t=>network(t)&&mode.value==='listener'});
  local.onchange=()=>{address.value=sample(local.value)};
  const allowListen=field('allowListen','checkbox','السماح بالاستقبال على هذا العنوان المحلي','Listen on this local interface',
    {required:true,visible:t=>network(t)&&mode.value==='listener',wide:true});
  const alpha=field('alpha','checkbox','خلفية شفافة','Transparent background',{visible:t=>t==='web'});
  const approved=field('approved','checkbox','أثق بهذا النطاق لعرض جرافيك صامت','Trust this domain for muted graphics',
    {required:true,visible:t=>t==='web',wide:true});
  address.oninput=()=>{allowListen.checked=false;approved.checked=false};
  const hint=node('div',form,'input-bank-hint input-wide');
  const actions=node('div',form,'input-bank-actions input-wide');
  const submit=button(actions,'Cable','ربط المصدر','Connect input');
  submit.type='submit';
  const open=button(actions,'Link2','فتح مرجع YouTube','Open YouTube reference');
  open.type='submit';
  button(actions,'X','إلغاء','Cancel',()=>{reset();add.focus()});
  const body=node('div',container,'input-bank-rows');
  const empty=node('p',container,'input-empty');
  label(empty,'أضف كاميرا أو مراسلًا أو صفحة جرافيك للمعاينة.','Connect a camera, remote feed or web graphic for preview.');
  function reset(){
    form.reset();form.hidden=true;
    add.setAttribute('aria-expanded','false');
    options.replaceChildren();picker.replaceChildren();
    warn();refresh();
  }
  function sample(host='127.0.0.1'){
    const type=kind.value;
    if(type==='srt')return 'srt://'+host+':9000';
    if(type==='rtmp')return 'rtmp://'+host+':1935/live/camera';
    if(type==='youtube')return 'https://www.youtube.com/watch?v=…';
    return 'https://graphics.example.org/title';
  }
  function refresh(){
    const type=kind.value;
    if(type!==currentType){
      currentType=type;
      address.value='';secret.value='';streamId.value='';
      mode.value='caller';allowListen.checked=false;approved.checked=false;
    }
    for(const {wrap,el,visible} of fields){
      wrap.hidden=!!visible&&!visible(type);
      el.disabled=wrap.hidden||pending;
    }
    discover.hidden=type!=='ndi';
    open.hidden=type!=='youtube';
    submit.hidden=!open.hidden;
    const listen=network(type)&&mode.value==='listener';
    address.placeholder=sample(listen?'127.0.0.1':'studio.example.org');
    hint.textContent=type==='youtube'?L('يفتح الرابط في المتصفح للمشاهدة فقط.','Opens the original video for reference only.'):
      type==='web'?L('صفحة HTTPS معتمدة. يُحظر الصوت والمحتوى من نطاقات أخرى.','Approved HTTPS graphics only. Audio and cross-site resources are blocked.'):
      listen?L('استخدم عنوان هذا الجهاز ومنفذًا من 1024 إلى 65535.','Use the local interface and a port from 1024 to 65535.'):
      type==='srt'?L('أدخل العنوان والمنفذ فقط. تُضبط خيارات SRT هنا.','Enter host and port only. Set SRT options here.'):'';
    for(const el of controls)el.disabled=pending||training;
  }
  async function invoke(payload){
    if(pending||training)return;
    pending=true;refresh();warn();
    try{
      const reply=await request(payload);
      if(!reply?.ok){warn(reply?.reason||'busy');return}
      if(reply.sources)onChange(reply.sources);
      return reply;
    }catch{warn('busy')}
    finally{pending=false;refresh()}
  }
  kind.onchange=refresh;
  mode.onchange=async()=>{
    address.value='';allowListen.checked=false;refresh();
    if(mode.value!=='listener')return;
    const result=await invoke({action:'interfaces'});
    if(!result)return;
    local.replaceChildren();
    for(const host of result.interfaces)local.add(new Option(host,host));
    address.value=sample(local.value);
  };
  form.onsubmit=async event=>{
    event.preventDefault();
    const type=kind.value;
    if(network(type)&&mode.value==='listener'){
      try {if(new URL(address.value.trim()).hostname!==local.value)throw Error()}
      catch{return warn('invalid')}
    }
    const payload=type==='youtube'?{action:'youtube',url:address.value}:
      {action:'add',type,name:name.value,url:address.value,mode:mode.value,
       source:ndi.value,latency:Number(latency.value),secret:secret.value,streamId:streamId.disabled?'':streamId.value,
       alpha:alpha.checked,approved:approved.checked,allowListen:allowListen.checked};
    if(await invoke(payload)){reset();add.focus()}
  };
  function makeRow(id){
    const line=node('div',body,'input-source');
    const select=node('button',line,'input-preview');
    select.type='button';select.onclick=()=>{if(report[id]?.ready)onSelect(id)};
    const image=node('img',select);image.alt='';
    const copy=node('span',select);
    const name=node('bdi',copy);
    const info=node('small',copy);
    const remove=node('button',line,'input-remove');
    remove.type='button';
    remove.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true">'+icons.Unplug+'</svg>';
    remove.onclick=async()=>{if(!isProtected(id))await invoke({action:'remove',id})};
    return{line,select,name,image,info,remove};
  }
  function update(value={}){
    report=value||{};
    if(language!==english()){
      language=english();for(const set of references)set();refresh();
    }
    for(const [id,row] of rows)if(!Object.hasOwn(report,id)){row.line.remove();rows.delete(id)}
    for(const [id,input] of Object.entries(report)){
      if(!rows.has(id))rows.set(id,makeRow(id));
      const row=rows.get(id);
      const {line,select,name,image,info,remove}=row;
      const active=isProtected(id);
      const thumb=input.thumbnail;
      if(thumb!==row.thumb){
        row.thumb=thumb;
        if(thumb?.startsWith('data:image/jpeg;base64,')){
          image.src=thumb;
          image.hidden=false;
        }else image.hidden=true;
      }
      const stamp=[input.status,input.ready,input.audio,input.name,active,pending,language].join('|');
      if(row.stamp===stamp)continue;
      row.stamp=stamp;
      line.dataset.state=input.status;
      select.disabled=!input.ready;
      select.title=L('معاينة ','Preview ')+input.name;
      name.textContent=input.name;
      info.textContent=input.type.toUpperCase()+' · '+T(states[input.status]??states.connecting)+
        (input.ready&&!input.audio?L(' · صامت',' · Silent'):'');
      remove.disabled=active||pending;
      remove.title=active?T(messages.protected):L('فصل ','Disconnect ')+input.name;
      remove.setAttribute('aria-label',remove.title);
    }
    empty.hidden=rows.size>0||training;
    if(count.textContent!==rows.size+' / 8')count.textContent=rows.size+' / 8';
  }
  if(training)label(message,...messages.disabled);
  refresh();update();
  return{update};
}
