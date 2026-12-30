import {useEffect, useRef, useState} from 'react';
import { Sparkles, X, Check, ArrowDownToLine, Play, Pause, Maximize2, Minimize2 } from 'lucide-react';
import { timeline, sizes, sceneKinds, type Project } from './project';
import { slideStyleFor, slideStyleLabels, type SlideStyle } from './slideStyle';
import { applyPlan, issuesFor, parsePlan, sourceConflicts, storyboardPrompt, type Brief, type SuggestedShot } from './storyboardPlan';
import { storyboardRoutes, requestStoryboard, type StoryboardRoute } from './storyboardGateway';
import { confirmDialog } from '../../services/dialogs';
import { drawFrame } from './draw';

type Props={project:Project; index?:number; free?:boolean; close:()=>void; apply:(p:Project)=>void; pending:(v:boolean)=>void; onDraft:()=>void};
const styles:SlideStyle[]=['infographic','news','chronology','quote','social','program'];
export function Preview({p,animate=false}:{p:Project;animate?:boolean}) {
  const canvas=useRef<HTMLCanvasElement>(null);
  const panel=useRef<HTMLDivElement>(null);
  const [time,setTime]=useState(timeline(p)[0].end / 2);
  const [expanded,expand]=useState(false);
  const [fullscreenError,report]=useState(false);
  useEffect(()=>{
    if(!animate || !document.fullscreenEnabled)return;
    const sync=()=>expand(document.fullscreenElement===panel.current);
    document.addEventListener('fullscreenchange',sync);
    return ()=>document.removeEventListener('fullscreenchange',sync);
  },[animate]);
  async function resize(){
    report(false);
    try {
      if(expanded)await document.exitFullscreen();
      else await panel.current?.requestFullscreen();
    }catch{report(true);}
  }
  const [w,h]=sizes[p.aspect??'16:9'];
  const frame=Math.min(time,p.duration-.01);
  useEffect(()=>{ if (canvas.current) drawFrame(canvas.current,p,frame); },[p,frame]);
  const [playing,setPlaying]=useState(false);
  useEffect(()=>{
    if(!playing || !animate)return;
    const start=performance.now();
    const timer=window.setInterval(()=>{
      const next=(performance.now()-start)/1000;
      if(document.hidden || next>=p.duration){setPlaying(false);window.clearInterval(timer);}
      setTime(Math.min(next,p.duration));
    },40);
    return ()=>window.clearInterval(timer);
  },[playing,animate,p]);
  const resizeLabel=expanded?'تصغير معاينة الفيديو الحر':'تكبير معاينة الفيديو الحر';
  return <div className="ag-plan-preview" ref={panel}>
    <canvas ref={canvas} width={w} height={h} aria-label="معاينة الشرائح المختارة"/>
    <div className="ag-plan-controls" dir="ltr">
      {animate&&<button type="button" aria-label={playing?'إيقاف المعاينة':'تشغيل المعاينة'}
        title={playing?'إيقاف المعاينة':'تشغيل المعاينة'} onClick={()=>setPlaying(!playing)}>
        {playing?<Pause size={17}/>:<Play size={17}/>}
      </button>}
      <input type="range" dir="ltr" aria-label="موضع معاينة الاقتراح" min={0} max={p.duration} step={.1}
        value={frame} onChange={e=>{setPlaying(false);setTime(+e.target.value);}}/>
      {animate&&<span>{frame.toFixed(1)} / {p.duration} ث</span>}
      {animate&&document.fullscreenEnabled&&<button type="button" aria-label={resizeLabel} title={resizeLabel} onClick={()=>void resize()}>
        {expanded?<Minimize2 size={17}/>:<Maximize2 size={17}/>}
      </button>}
    </div>
    {fullscreenError&&<small role="alert">تعذّر تغيير حجم المعاينة. أعد المحاولة.</small>}
  </div>;
}

export function StoryboardAssistant({project,index,free,close,apply,pending,onDraft}:Props) {
  const [base]=useState(project);
  const original=index===undefined ? undefined : timeline(base)[index]?.shot;
  const [input,setInput]=useState<Brief>({title:base.sample?'':base.title,source:base.sample?'':base.source,
    content:free?base.storyboard?.text||'':'',request:'',duration:original?.seconds ?? base.duration,style:slideStyleFor(base),aspect:base.aspect??'16:9',original});
  const [models,setModels]=useState<StoryboardRoute[]>();
  const [chosen,choose]=useState('');
  const [waiting,wait]=useState(false);
  const [error,report]=useState('');
  const [plan,setPlan]=useState<SuggestedShot[]>([]);
  const [checks,setChecks]=useState<number[]>([]);
  const [reviewed,review]=useState(false);
  const [retry,refresh]=useState(0);
  const active=useRef<AbortController|null>(null);
  const panel=useRef<HTMLElement>(null);
  useEffect(()=>{
    const ctrl=new AbortController();
    panel.current?.focus();
    storyboardRoutes(ctrl.signal).then(routes=>{
      if (ctrl.signal.aborted) return;
      setModels(routes);choose(routes[0]?.id??'');
    }).catch(()=>{if (!ctrl.signal.aborted) setModels([]);});
    return ()=>{ctrl.abort();active.current?.abort();};
  },[retry]);
  const route=models?.find(m=>m.id===chosen);
  const stale=project!==base;
  const conflicts=sourceConflicts(input.content);
  function edit(patch:Partial<Brief>) {
    onDraft();
    setInput(old=>({...old,...patch}));setPlan([]);setChecks([]);report('');review(false);
  }
  async function generate() {
    if (!route || active.current || stale) return;
    const controller=new AbortController();
    active.current=controller;
    wait(true);pending(true);report('');
    try {
      const response=await requestStoryboard(route,storyboardPrompt(input),controller.signal);
      if(controller.signal.aborted) return;
      const suggestions=parsePlan(response,input);
      onDraft();
      setPlan(suggestions);setChecks([]);review(false);
    } catch (e) {
      if(!controller.signal.aborted) report(e instanceof Error ? e.message : 'تعذر إعداد المقترح. بقي مشروعك محفوظًا كما هو.');
    } finally {
      if(active.current===controller){active.current=null;wait(false);pending(false);}
    }
  }
  const selected=plan.filter((_,i)=>checks.includes(i));
  let candidate:Project|undefined;
  let issue='';
  if (selected.length) {
    try { candidate=applyPlan(base,input,selected,index); }
    catch(e){issue=e instanceof Error ? e.message : 'راجع الشرائح.';}
  }
  const ready=!!input.title.trim() && !!input.source.trim() && !!(input.content.trim() || input.rows) &&
    Number.isInteger(input.duration) && input.duration>=(original ? 1 : 6) && input.duration<=90;
  async function accept() {
    if (!candidate || stale || !reviewed || waiting) return;
    if(free){apply(candidate);return;}
    if (await confirmDialog({title:original?'استبدال المشهد الحالي؟':'تطبيق الشرائح المحددة؟',
      message:original?'سيتغيّر هذا المشهد فقط. يبقى توقيت المشروع والتعليق العام كما هما.':
        'ستحل الشرائح المحددة ونص التعليق محل المشاهد الحالية. تبقى مسارات الصوت المرفقة، فراجع توافقها مع التوقيت الجديد. يمكنك التراجع.',
      confirmLabel:'تطبيق على المشروع',focusCancel:true})) apply(candidate);
  }
  return <section className="ag-panel ag-assistant" ref={panel} tabIndex={-1} aria-label="مساعد الشرائح">
    <h2><Sparkles size={18}/>{original?'اقتراح بديل للشريحة '+((index??0)+1):'من المصدر إلى شرائح'}
      <button type="button" aria-label="إغلاق مساعد الشرائح" disabled={waiting} onClick={close}><X size={16}/></button></h2>
    <div className="ag-assist-grid">
      <fieldset className="ag-body" disabled={waiting||stale}>
        {original && <p>المشهد الحالي · {original.heading} {original.text} · {original.seconds} ث</p>}
        <div className="ag-pair">
          <label>عنوان المقترح<input value={input.title} maxLength={72} onChange={e=>edit({title:e.target.value})}/></label>
          <label>مرجع المادة<input value={input.source} maxLength={94} onChange={e=>edit({source:e.target.value})}/></label>
        </div>
        <label>نص المصدر<textarea rows={4} maxLength={6000} value={input.content}
          placeholder="ألصق الخبر أو الحقائق التي تريد استخدامها فقط" onChange={e=>edit({content:e.target.value})}/></label>
        {base.storyboard?.text && <button type="button" onClick={()=>edit({content:base.storyboard!.text,source:base.storyboard!.source})}>استخدام النص المُعدّ</button>}
        {!base.sample && !base.tablePending && <label className="ag-check"><input type="checkbox" checked={!!input.rows}
          onChange={e=>edit({rows:e.target.checked?base.rows:undefined})}/>إرفاق أرقام الجدول الحالي</label>}
        {input.rows && <small>{input.rows.map(r=>r.name+' '+r.value).join(' · ')}</small>}
        {conflicts.length>0 && <p role="alert">تكرّر العنوان بأرقام مختلفة. وضّح الفترة أو صحّح القيم في {conflicts.join('، ')}</p>}
        {!original && <div className="ag-pair">
          <label>أسلوب الشرائح<select value={input.style} onChange={e=>edit({style:e.target.value as SlideStyle})}>{styles.map(k=><option key={k} value={k}>{slideStyleLabels[k]}</option>)}</select></label>
          <label>مدة المقترح بالثواني<input type="number" min={6} max={90} value={input.duration||''} onChange={e=>edit({duration:+e.target.value})}/></label>
          <label>مقاس العرض<select value={input.aspect} dir="ltr" onChange={e=>edit({aspect:e.target.value as Brief['aspect']})}>{Object.keys(sizes).map(k=><option key={k}>{k}</option>)}</select></label>
        </div>}
        <label>توجيه للمساعد<input maxLength={450} value={input.request} placeholder="مثلاً، اختصر الجمل وابدأ بأهم رقم" onChange={e=>edit({request:e.target.value})}/></label>
        {original && <div className="ag-row">{['اختصر النص','غيّر الصياغة','اقترح معالجة بصرية أخرى'].map(t=>
          <button key={t} type="button" onClick={()=>edit({request:t})}>{t}</button>)}</div>}
        {models?.length ? <label>النموذج<select value={chosen} onChange={e=>choose(e.target.value)}>
          {models.map(m=><option key={m.id} value={m.id}>{m.label}</option>)}</select></label> :
          models ? <p>لا يوجد نموذج متاح لحسابك الآن. يمكنك مواصلة التحرير يدويًا.
            <button type="button" onClick={()=>{setModels(undefined);refresh(r=>r+1);}}>إعادة الفحص</button></p> : <small>جارٍ قراءة النماذج المسموحة…</small>}
        <small>{route?.external?'ستراجع الطلب قبل إرساله إلى المزوّد الخارجي. قد ينطبق تسعير المزوّد.':'تُستخدم الحقول أعلاه فقط.'} لا تُرفق الصور أو الصوت أو سجل المحادثات.</small>
        <button type="button" className="ag-primary" disabled={!ready || !route || !!conflicts.length} onClick={()=>void generate()}>
          <Sparkles size={16}/>{waiting?'جارٍ إعداد المقترح…':plan.length?'اقتراح بديل':'اقتراح الشرائح'}</button>
      </fieldset>
      <div className="ag-body">
        {waiting && <button type="button" onClick={()=>{active.current?.abort();active.current=null;wait(false);pending(false);}}>إيقاف الطلب</button>}
        {error && <p role="alert">{error}</p>}
        {stale && <p role="alert">تغيّر المشروع. أغلق المقترح وافتح المساعد على النسخة الحالية.</p>}
        {!plan.length && !waiting && <p>أدخل عنوانًا ومرجعًا ومادة، ثم اطلب اقتراحًا. ستظهر الشرائح هنا مع مقتطف كل شريحة ومدتها. يبقى المشروع كما هو حتى تراجع الاختيار.</p>}
        {!!plan.length && <>
          <strong>مراجعة الشرائح · {checks.length} من {plan.length}</strong>
          {plan.map((s,i)=>{
            const problems=issuesFor(s,input);
            function modify(patch:Partial<SuggestedShot>) {
              setPlan(old=>old.map((v,k)=>k===i?{...v,...patch}:v));review(false);
            }
            return <fieldset key={i} className="ag-suggestion" disabled={waiting||stale}>
              <label className="ag-check"><input type="checkbox" checked={checks.includes(i)} onChange={e=>{
                setChecks(e.target.checked?[...checks,i]:checks.filter(k=>k!==i));review(false);
              }}/>الشريحة {i+1} · {sceneKinds[s.kind]} · {s.seconds} ث</label>
              <b>{s.heading}</b> {s.text}
              <blockquote>{s.evidence} — {input.source}</blockquote>
              <small>التعليق المقترح · {s.narration} {s.narration.split(/\s+/).length>s.seconds*2.5 && '· أطول من المدة المقدّرة'}</small>
              {problems.map(w=><p key={w} role="alert">{w}</p>)}
              <details><summary>تعديل المقترح</summary>
                <label>العنوان<input maxLength={96} value={s.heading} onChange={e=>modify({heading:e.target.value})}/></label>
                <label>النص<textarea aria-label="النص" maxLength={240} value={s.text} onChange={e=>modify({text:e.target.value})}/></label>
                <label>المقتطف<input maxLength={300} value={s.evidence} onChange={e=>modify({evidence:e.target.value})}/></label>
                <label>التعليق<textarea maxLength={300} value={s.narration} onChange={e=>modify({narration:e.target.value})}/></label>
                {!original && <label>الثواني<input type="number" min={1} max={90} value={s.seconds||''} onChange={e=>modify({seconds:Math.max(1,Math.min(90,Math.round(+e.target.value)))})}/></label>}
              </details>
            </fieldset>;
          })}
          {issue && <p role="alert">{issue}</p>}
          {candidate && !original && <Preview p={candidate}/>}
          {candidate && <p>المدة بعد التطبيق · {candidate.duration} ثانية. {original && 'لن يتغير التعليق العام.'}</p>}
          <label className="ag-check"><input type="checkbox" checked={reviewed} disabled={!candidate} onChange={e=>review(e.target.checked)}/>راجعت النصوص والأرقام ومصادرها</label>
          <button type="button" className="ag-primary" disabled={!reviewed||!candidate||stale||waiting} onClick={()=>void accept()}>
            <Check size={16}/>اعتماد المحدد</button>
          {original && <button type="button" onClick={()=>void navigator.clipboard.writeText(plan[0].narration).then(()=>report('نُسخ نص التعليق.'),()=>report('تعذر النسخ. حدّد النص يدويًا.'))}>
            <ArrowDownToLine size={16}/>نسخ التعليق المقترح</button>}
        </>}
      </div>
    </div>
  </section>;
}
