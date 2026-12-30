import { useEffect, useRef, useState } from 'react';
import { Download, Image as Picture, Sparkles, Trash2, X } from 'lucide-react';
import { dataStore } from '../../services/dataStore';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { aiImageModels, aiImageReferenceChars, aiImagePromptLimit } from '../../shared/aiImageModels';
import { download } from './transport';
import { pixels } from './mapImage';
import { drawPoster } from './posterCanvas';
import { PosterFonts } from './PosterFonts';
import { fontStacks } from './appearance';
import './poster.css';

const endpoint = '/api/v1/ai-workspace/images';
type Model = {provider:string;model:string;reference:boolean};
const key = (m:Pick<Model,'provider'|'model'>) => m.provider+':'+m.model;
const label = (m:Model) => aiImageModels.find(row=>key(row)===key(m))?.label ?? m.model;
const shapes = { '1:1':1080, '4:5':1350, '9:16':1920 };
const empty = {title:'',body:'',source:'',description:''};
type Review = {requestKey:string;confirmation:string;maximum?:string};

export function PosterStudio({userId,onDirty,free=false,onBusy}:{userId:string;onDirty:(value:boolean)=>void;free?:boolean;onBusy?:(value:boolean)=>void}) {
  const [copy,edit]=useState(empty);
  const [aspect,size]=useState<keyof typeof shapes>('1:1');
  const [layout,style]=useState<'cover'|'split'|'type'>('cover');
  const [accent,tint]=useState('#19d4b8');
  const [models,offer]=useState<Model[]>([]);
  const [choice,select]=useState<string>();
  const [reference,attach]=useState<HTMLCanvasElement>();
  const [art,apply]=useState<HTMLCanvasElement>();
  const [revision,propose]=useState<HTMLCanvasElement>();
  const [editing,modify]=useState(false);
  const [instruction,instruct]=useState('');
  const [font,chooseFont]=useState(fontStacks.madar);
  const [serial,reset]=useState(0);
  const [share,allow]=useState(false);
  const [error,report]=useState('');
  const [problem,warn]=useState('');
  const [working,busy]=useState(false);
  const [ready,enable]=useState(false);
  const canvas=useRef<HTMLCanvasElement>(null);
  const current=useRef<AbortController | null>(null);
  const selected=models.find(m=>key(m)===choice) ?? (choice===undefined ? models[0] : undefined);
  const text=!!(copy.title.trim() || copy.body.trim());
  const canGenerate=free ? !!copy.description.trim() : text;
  const dirty=!!(reference || art || revision || instruction || font!==fontStacks.madar || Object.values(copy).some(Boolean));
  const height=shapes[aspect];
  const source=art ?? reference;
  const photo=revision ?? source;
  const visible=text || !!photo;
  useEffect(()=>{onDirty(dirty || working);},[onDirty,dirty,working]);
  useEffect(()=>{onBusy?.(working);},[working,onBusy]);
  useEffect(()=>{
    const request=new AbortController();
    const scope=dataStore.foregroundScope(userId);
    if(scope) void apiFetch<{data:{models:Model[]}}>(endpoint,{signal:request.signal,cache:'no-store',redirect:'error'})
      .then(({data})=>{if(!request.signal.aborted && dataStore.foregroundScope(userId)===scope) offer(data.models);})
      .catch(()=>{if(!request.signal.aborted) report('تعذّر تحميل نماذج الصور. يمكنك التصميم محليًا.');});
    return ()=>{request.abort();current.current?.abort();};
  },[userId]);
  useEffect(()=>{
    let active=true;
    enable(false);warn('');
    if(!visible) return;
    const frame=requestAnimationFrame(async()=>{
      await document.fonts.ready;
      if(!active || !canvas.current) return;
      try {
        if (!text && photo) {
          canvas.current.width=photo.width;canvas.current.height=photo.height;
          canvas.current.getContext('2d')!.drawImage(photo,0,0);
        } else drawPoster(canvas.current,{...copy,layout,accent,width:1080,height,photo,font});
        enable(true);
      } catch(e) { warn(e instanceof Error?e.message:'تعذر رسم الصورة.'); }
    });
    return ()=>{active=false;cancelAnimationFrame(frame);};
  },[copy,layout,accent,height,photo,text,visible,font]);
  useEffect(()=>()=>{if(reference) reference.width=0;},[reference]);
  useEffect(()=>()=>{if(art) art.width=0;},[art]);
  useEffect(()=>{
    if(revision) canvas.current?.parentElement?.parentElement?.scrollIntoView({block:'center'});
  },[revision]);

  async function run(action:(signal:AbortSignal,check:()=>void)=>Promise<void>) {
    if(current.current) return;
    const request=new AbortController();
    const scope=dataStore.foregroundScope(userId);
    current.current=request;
    busy(true);report('');
    try {
      await action(request.signal,()=>{
        request.signal.throwIfAborted();
        if(scope!==dataStore.foregroundScope(userId)) throw Error('تغيّر الحساب. أعد فتح التصميم.');
      });
    } catch(e) {
      if(!request.signal.aborted) report(e instanceof Error && e.message ? e.message : 'تعذّر تجهيز الصورة.');
    } finally {
      if(current.current===request){current.current=null;busy(false);}
    }
  }
  function upload(file:File) {
    void run(async(_,check)=>{
      if(!file.size || file.size>8*1024*1024) throw Error('اختر صورة حتى ٨ ميغابايت.');
      const photo=await pixels(new Uint8Array(await file.arrayBuffer()),false,1920)
        .catch(()=>{throw Error('اختر صورة PNG أو JPEG سليمة حتى ١٦ ميغابكسل.');});
      check();attach(photo);apply(undefined);allow(false);modify(false);
    });
  }
  function generate() {
    if(!selected || (editing ? !source || !instruction.trim() || !selected.reference : !canGenerate)) return;
    const {provider,model}=selected;
    void run(async(signal,check)=>{
      const prompt=editing ? instruction.trim() : free ? copy.description.trim() : 'صمّم خلفية لمنشور إخباري بلا حروف أو شعارات، واترك مساحة هادئة للنص.\n'+
        (copy.description.trim() || [copy.title,copy.body].join('\n').trim());
      const upload=editing ? source : share && selected.reference ? reference : undefined;
      const image=upload?.toDataURL('image/jpeg',.82);
      if(image && image.length>aiImageReferenceChars) throw Error('حجم المرجع كبير. اختر صورة أصغر.');
      const params={provider,model,prompt,aspect,reference:image};
      const send=async<T,>(data:object)=>(await apiFetch<{data:T}>(endpoint,
        {method:'POST',signal,cache:'no-store',redirect:'error',json:{...params,...data}})).data;
      const review=await send<Review>({action:'review'});
      check();
      if(!await confirmDialog({title:'إرسال إلى '+label(selected)+'؟',message:[
        provider+' · '+model+' · '+aspect, prompt, !image?'لن تُرسل أي صورة.':editing && art?'ستُرسل آخر خلفية معتمدة مع الوصف.':'ستُرسل الصورة المرجعية مع الوصف.',
        review.maximum?'سقف الحجز '+review.maximum+' USD':'قد يفرض المزوّد رسومًا على هذا الطلب.',
        editing || free ? 'ستراجع النتيجة قبل اعتمادها.' : art?'ستحل النتيجة الجديدة محل الخلفية المولّدة.':'',
      ].join('\n'),confirmLabel:'توليد الصورة',focusCancel:true})) return;
      check();
      const result=await send<{image:string}>({action:'generate',consent:true,requestKey:review.requestKey,confirmation:review.confirmation});
      check();
      const photo=await pixels(Uint8Array.from(atob(result.image.split(',')[1]),c=>c.charCodeAt(0)),false,1920);
      check();if(editing || free) propose(photo);else apply(photo);
    });
  }
  async function clear() {
    if(!await confirmDialog({title:'مسح مسودة الصور؟',message:'ستُزال النصوص والصور من هذه المساحة فقط.',confirmLabel:'مسح الآن',danger:true,focusCancel:true})) return;
    edit(empty);apply(undefined);attach(undefined);allow(false);report('');style('cover');size('1:1');tint('#19d4b8');
    modify(false);instruct('');propose(undefined);chooseFont(fontStacks.madar);reset(v=>v+1);
  }
  const layers=<>
    <label>عنوان المنشور<input maxLength={100} placeholder="اكتب عنوانًا قصيرًا" value={copy.title} onChange={e=>edit({...copy,title:e.target.value})}/></label>
    <label>نص المنشور<textarea rows={3} maxLength={320} value={copy.body} placeholder="الفكرة التي تريد إبرازها" onChange={e=>edit({...copy,body:e.target.value})}/></label>
    <label>المصدر أو التوقيع<input maxLength={56} value={copy.source} onChange={e=>edit({...copy,source:e.target.value})}/></label>
    <PosterFonts key={serial} reference={reference} value={font} change={chooseFont}/>
  </>;
  return <section aria-label={free?'صورة من وصف':'تصميم منشور'} className="ag-poster">
    <div className="ag-panel">
      <h2><Picture size={18}/>{free?'صورة من وصف':'تصميم منشور'}
        <button type="button" className="ag-see" disabled={!visible} onClick={e=>e.currentTarget.closest('section')?.lastElementChild?.scrollIntoView({block:'center'})}>معاينة</button>
        <button type="button" disabled={working||!dirty} aria-label="مسح المسودة" title="مسح المسودة" onClick={clear}><Trash2 size={16}/></button>
      </h2>
      <fieldset className="ag-body" disabled={working||!!revision}>
        {free ? <>
          {!editing && <label>صِف الصورة التي تريدها<textarea rows={4} maxLength={aiImagePromptLimit}
            placeholder="مثلاً، ميناء عند الفجر بألوان مائية ومساحة هادئة للعنوان"
            value={copy.description} onChange={e=>edit({...copy,description:e.target.value})}/></label>}
          <details className="ag-free-layers"><summary>طبقة نص قابلة للتعديل</summary>{layers}</details>
        </> : layers}
        <div className="ag-row">
          <label>التكوين<select value={layout} onChange={e=>style(e.target.value as typeof layout)}>
            <option value="cover">غلاف</option><option value="split">صورة ونص</option><option value="type">اقتباس</option>
          </select></label>
          <label>المقاس<select value={aspect} onChange={e=>size(e.target.value as typeof aspect)}>
            <option value="1:1">مربع 1:1</option><option value="4:5">منشور 4:5</option><option value="9:16">قصة 9:16</option>
          </select></label>
          <label>اللون<input type="color" value={accent} onChange={e=>tint(e.target.value)}/></label>
        </div>
        <div className="ag-row">
          <label className="ag-file"><Picture size={16}/>{reference?'تبديل الصورة':'صورة مرجعية'}
            <input type="file" aria-label="صورة مرجعية" accept="image/png,image/jpeg" onChange={e=>{
              const file=e.target.files?.[0];e.target.value='';if(file) upload(file);
            }}/></label>
          {reference ? <button type="button" onClick={()=>{attach(undefined);allow(false);modify(false);}}><X size={16}/>إزالة المرجع</button> : <small>PNG أو JPEG · حتى ٨ م.ب.</small>}
          {art && <button type="button" onClick={()=>{apply(undefined);if(!reference)modify(false);}}>{reference?'الرجوع للأصل':'إزالة الخلفية المولّدة'}</button>}
        </div>
        <label>نموذج التصميم<select value={selected?key(selected):''} onChange={e=>{select(e.target.value);allow(false);modify(false);}}>
          <option value="">تصميم محلي دون إرسال</option>
          {models.map((m,i)=><option key={key(m)} value={key(m)}>{label(m)}{!i?' · الافتراضي':''}</option>)}
        </select></label>
        {selected?.reference && source && <div data-madar-tabs className="ag-switch" role="group" aria-label="طريقة إنشاء الصورة">
          <button type="button" aria-pressed={!editing} onClick={()=>modify(false)}>خلفية جديدة</button>
          <button type="button" aria-pressed={editing} onClick={()=>modify(true)}>تعديل صورة</button>
        </div>}
        {editing ? <>
          <label>وصف التعديل<textarea rows={3} maxLength={1600} placeholder="مثال، غيّر الإضاءة إلى ضوء الغروب واترك المباني كما هي"
            value={instruction} onChange={e=>instruct(e.target.value)}/></label>
          <small>بعد التأكيد ستُرسل {art?'آخر خلفية معتمدة':'الصورة المرجعية'} والوصف دون طبقة النص.</small>
          <button type="button" disabled={!instruction.trim()} onClick={generate}><Sparkles size={16}/>معاينة التعديل</button>
        </> : selected && <>
          {!free && <label>وصف الخلفية<textarea rows={2} maxLength={1600} value={copy.description} placeholder="اتركه فارغًا لاستخدام عنوان المنشور ونصه"
            onChange={e=>edit({...copy,description:e.target.value})}/></label>}
          {reference && (selected.reference ? <label className="ag-check"><input type="checkbox" checked={share}
            onChange={e=>allow(e.target.checked)}/>إرسال الصورة المرجعية إلى المزوّد عند التوليد</label> : <small>تسمح السياسة باستخدام المرجع محليًا فقط.</small>)}
          <button className={free?'ag-primary':undefined} type="button" disabled={!canGenerate} onClick={generate}><Sparkles size={16}/>{free?'مراجعة طلب الصورة':'توليد الخلفية'}</button>
        </>}
        {free&&!selected&&<small>التصميم محلي. أضف صورة ونصًا أو اختر نموذجًا متاحًا لتوليد الصورة من الوصف.</small>}
      </fieldset>
      {working && <div className="ag-row" role="status">جارٍ تجهيز الصورة… <button type="button" onClick={()=>current.current?.abort()}>إيقاف</button></div>}
      {error && <p role="alert">{error}</p>}
    </div>
    <div className="ag-panel">
      <h2>المعاينة<small dir="ltr">{!text && photo ? photo.width+' × '+photo.height : '1080 × '+height}</small>
        <button type="button" className="ag-primary" disabled={!ready||!visible||working||!!revision} onClick={()=>{
          canvas.current?.toBlob(blob=>{if(blob) download(blob,'Madar-'+Date.now()+'.png');else report('تعذّر تنزيل الصورة.');});
        }}><Download size={16}/>تنزيل PNG</button>
      </h2>
      {revision && <div className="ag-row ag-compare">
        <button type="button" className="ag-primary" disabled={!ready} onClick={()=>{apply(revision);propose(undefined);instruct('');}}>{free&&!editing?'اعتماد الصورة':'اعتماد التعديل'}</button>
        <button type="button" onClick={()=>propose(undefined)}>{free&&!editing?'تجاهل الصورة':'تجاهل التعديل'}</button>
      </div>}
      <div className="ag-proof">
        {visible && <canvas ref={canvas} hidden={!!problem} aria-label="معاينة المنشور"/>}
        {problem ? <p role="alert">{problem}</p> : !visible && <span>{free?'تظهر الصورة هنا قبل اعتمادها.':'اكتب عنوانًا أو نصًا لمعاينة التصميم'}</span>}
      </div>
      <small>مسودة مؤقتة على هذا الجهاز. نزّل المنشور قبل المغادرة.</small>
    </div>
  </section>;
}
