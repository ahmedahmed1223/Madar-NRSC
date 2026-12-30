import {useEffect, useRef, useState} from 'react';
import {ArrowLeft, Clapperboard, Image as Picture, ImagePlus, Sparkles, Trash2, X} from 'lucide-react';
import {PosterStudio} from './PosterStudio';
import {Preview, StoryboardAssistant} from './StoryboardAssistant';
import {type Project,sizes} from './project';
import {preparePhoto} from './photo';
import {freeProject,photoSequence,type FreeBrief} from './freeProject';
import {confirmDialog} from '../../services/dialogs';
import './freeStudio.css';

interface Props {
  userId:string;visible:boolean;onDirty:(v:boolean)=>void;onBusy:(v:boolean)=>void;apply:(project:Project)=>void;
}
const initial:FreeBrief={title:'',text:'',source:'',aspect:'16:9',duration:15,photos:[]};
export function FreeStudio({userId,onDirty,onBusy,visible,apply}:Props){
  const [brief,setBrief]=useState(initial);
  const [draft,setDraft]=useState<Project>();
  const [error,report]=useState('');
  const [image,setImage]=useState(false);
  const [imageDirty,markImage]=useState(false);
  const [rights,grant]=useState(false);
  const [working,pending]=useState(false);
  const [assistant,open]=useState(false);
  const [aiDirty,mark]=useState(false);
  const reading=useRef<AbortController|null>(null);
  const preview=useRef<HTMLElement>(null);
  const busy=working||assistant;
  useEffect(()=>{onDirty(!!(imageDirty||draft||brief!==initial||working||aiDirty));},[onDirty,imageDirty,draft,brief,working,aiDirty]);
  useEffect(()=>{onBusy(working);},[onBusy,working]);
  useEffect(()=>()=>reading.current?.abort(),[]);
  function edit(patch:Partial<FreeBrief>){
    setBrief(old=>({...old,...patch}));setDraft(undefined);report('');
  }
  async function attach(files:File[]){
    if(reading.current || !files.length || !rights || !brief.source.trim())return;
    if(files.length+brief.photos.length>8){report('اختر ثماني صور على الأكثر.');return;}
    const job=new AbortController();
    reading.current=job;
    pending(true);
    try{
      const photos=brief.photos.slice();
      for(const file of files){
        photos.push(await preparePhoto(file,brief.source.trim()));
        if(job.signal.aborted)return;
      }
      edit({photos});grant(false);
    }catch{
      if(!job.signal.aborted)report('تعذّر فتح الصور. اختر ملفات JPEG أو PNG حتى ٨ ميغابايت و١٦ مليون بكسل لكل صورة.');
    }finally{
      reading.current=null;
      if(!job.signal.aborted)pending(false);
    }
  }
  function generate(){
    try{
      const project=freeProject(brief);
      setDraft(project);report('');
      requestAnimationFrame(()=>preview.current?.scrollIntoView({block:'nearest'}));
    }catch(e){report((e as Error).message);}
  }
  async function reset(){
    if(!await confirmDialog({title:'مسح مسودة الفيديو الحر؟',message:'يبقى مشروع محرّر الفيديو دون تغيير.',confirmLabel:'مسح',danger:true,focusCancel:true}))return;
    setDraft(undefined);setBrief(initial);grant(false);report('');
  }
  async function close(){
    if(aiDirty && !await confirmDialog({title:'تجاهل مقترح الشرائح؟',message:'ستبقى المعاينة السابقة.',confirmLabel:'تجاهل',focusCancel:true}))return;
    open(false);mark(false);
  }
  return <section className="ag-free" aria-label="الوضع الحر">
    <div className="ag-row ag-head">
      <div data-madar-tabs role="group" aria-label="المخرج المطلوب" className="ag-switch">
        <button type="button" disabled={busy} aria-pressed={!image} onClick={()=>setImage(false)}><Clapperboard size={16}/>فيديو متحرك</button>
        <button type="button" disabled={busy} aria-pressed={image} onClick={()=>setImage(true)}><Picture size={16}/>صورة من وصف</button>
      </div>
    </div>
    {(image||imageDirty)&&<div hidden={!image}><PosterStudio userId={userId} free onDirty={markImage} onBusy={pending}/></div>}
    <div hidden={image}>
      {assistant&&draft&&<StoryboardAssistant project={draft} free pending={pending} close={()=>void close()} onDraft={()=>mark(true)}
        apply={next=>{
          try{
            const shots=photoSequence(next.shots!,brief.photos,next.duration);
            setDraft({...next,shots});mark(false);open(false);report('');
            requestAnimationFrame(()=>preview.current?.scrollIntoView({block:'nearest'}));
          }catch(e){report((e as Error).message);}
        }}/>}
      <div className="ag-free-grid" data-aspect={draft?.aspect}>
        <div className="ag-panel">
          <h2>من نص أو صور إلى مشاهد
            <button type="button" disabled={busy||brief===initial} aria-label="مسح مسودة الفيديو الحر" title="مسح مسودة الفيديو الحر" onClick={reset}><Trash2 size={16}/></button>
          </h2>
          <fieldset className="ag-body" disabled={busy}>
            <label>نص الفيديو<textarea maxLength={6000} rows={3} placeholder="اكتب فكرة كل مشهد في سطر، أو ابدأ بالصور وحدها"
              value={brief.text} onChange={e=>edit({text:e.target.value})}/></label>
            <label>مصدر النص أو الصور<input value={brief.source} maxLength={72} placeholder="المراسل أو الجهة المالكة للصور"
              onChange={e=>{edit({source:e.target.value});grant(false);}}/></label>
            <details>
              <summary><ImagePlus size={16}/>إضافة صور {brief.photos.length>0&&'· '+brief.photos.length+'/8'}</summary>
              <label className="ag-check"><input type="checkbox" checked={rights} onChange={e=>grant(e.target.checked)}/>أملك حق استخدام هذه الصور</label>
              <label className="ag-file">اختيار الصور<input type="file" aria-label="صور الفيديو" accept="image/png,image/jpeg" multiple
                disabled={!rights||!brief.source.trim()||brief.photos.length>=8}
                onChange={e=>{const list=Array.from(e.target.files||[]);e.target.value='';void attach(list);}}/></label>
              <small>اكتب المصدر وحدد حق الاستخدام أولًا. ترتبط كل صورة بسطر بالترتيب.</small>
            </details>
            {!!brief.photos.length&&<div className="ag-row ag-free-images">
              {brief.photos.map((item,i)=><button type="button" key={i} title={item.credit} aria-label={'إزالة الصورة '+(i+1)}
                onClick={()=>edit({photos:brief.photos.filter((_,n)=>i!==n)})}>
                <img src={'data:image/jpeg;base64,'+item.jpeg} alt=""/>{i+1}<X size={13}/>
              </button>)}
            </div>}
            <div className="ag-pair">
              <label>المقاس<select value={brief.aspect} dir="ltr" onChange={e=>edit({aspect:e.target.value as FreeBrief['aspect']})}>
                {Object.keys(sizes).map(aspect=><option key={aspect}>{aspect}</option>)}
              </select></label>
              <label>مدة المشاهد بالثواني<input type="number" min={6} max={90} value={brief.duration||''}
                onChange={e=>edit({duration:+e.target.value})}/></label>
            </div>
            <details><summary>تخصيص العنوان</summary><label>عنوان اختياري<input value={brief.title} maxLength={72} placeholder="تلقائي من النص" onChange={e=>edit({title:e.target.value})}/></label></details>
            <button type="button" className="ag-primary" onClick={generate} disabled={!brief.photos.length&&!brief.text.trim()}>
              <Clapperboard size={16}/>إنشاء معاينة محلية</button>
            <small>تتحرك النصوص والصور على جهازك. لا تُرسل الصور عند طلب اقتراح للنص.</small>
          </fieldset>
          {error&&<p role="alert">{error}</p>}
        </div>
        <section className="ag-panel" ref={preview} aria-label="معاينة الفيديو الحر">
          <h2>المعاينة{draft&&<small>المشاهد {draft.shots?.length} · {draft.duration} ث</small>}</h2>
          {draft?<div className="ag-body">
            {visible&&!image&&!assistant&&<Preview p={draft} animate/>}
            {!brief.source.trim()&&<small>أضف مصدرًا قبل التسليم. يظهر الآن «مسودة محلية».</small>}
            <div className="ag-row">
              <button type="button" className="ag-primary" disabled={busy} onClick={()=>apply(draft)}>تحرير الفيديو وتصديره<ArrowLeft size={16}/></button>
              {brief.text.trim()&&<button type="button" disabled={busy} onClick={()=>open(true)}><Sparkles size={16}/>اقتراح شرائح بالذكاء الاصطناعي</button>}
            </div>
          </div>:<div className="ag-free-empty">اختر النص أو الصور وأنشئ المعاينة، ثم عدّل المشاهد والصوت قبل التصدير.</div>}
        </section>
      </div>
    </div>
  </section>;
}
