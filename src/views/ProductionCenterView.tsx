import { useEffect,useMemo,useRef,useState,useSyncExternalStore } from 'react';
import { ArrowUpLeft,CalendarDays,RefreshCw,Search } from 'lucide-react';
import { apiFetch } from '../services/http';
import { dataStore } from '../services/dataStore';
import { apiService } from '../services/api';
import { authClient } from '../services/authClient';
import { PRODUCTION_RECORD_LABELS,productionRecordKey } from '../shared/productionRelations';
import type { ProductionCenterFilter,ProductionCenterItem,ProductionCenterPage } from '../shared/productionCenter';
import { WORK_FOCUS_STAGE_LABELS } from '../shared/workFocus';
import { summarizeProductionEvidence } from '../shared/productionEvidence';
import { productionAttention } from '../shared/productionAttention';
import { ProductionAttentionList } from './ProductionAttentionList';
import { statusLabel } from '../shared/labels';
import { arabicDate } from '../shared/dates';
import { stationWorkDay,stationWorkTime } from '../shared/myWork';
import { requestStatusName } from '../shared/production';
import { CARD_STATUSES } from '../shared/productionCards';
import { UserNameSelect } from '../components/common/UserNameSelect';
import { RelatedProductionPanel } from '../components/common/RelatedProductionPanel';
import type { User } from '../types';

const subscribe=(notify:()=>void)=>dataStore.subscribe(()=>notify());
const field='min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-2.5 text-sm text-slate-900';
const btnBase='inline-flex min-h-11 items-center justify-center gap-1 rounded-lg border px-2 text-xs sm:px-3 sm:text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';
const btn=btnBase+' border-slate-300 bg-white text-slate-800 hover:bg-slate-50';
const primary=btnBase+' border-blue-700 bg-blue-700 text-white hover:bg-blue-800';
const stageEntries=Object.entries(WORK_FOCUS_STAGE_LABELS);
const statusKind={news:'news',episodes:'episode',programs:'program',tasks:'task'} as const;
type View='attention'|'upcoming'|'stage'|'records'|'dates';
type Snapshot={authority:string;filter:string;value:ProductionCenterPage};
const path='/api/v1/production-center';

export function ProductionCenterView({currentUser,onNavigate}:{currentUser:User;onNavigate:(path:string)=>void}){
 const actor=currentUser.id;
 const authority=useSyncExternalStore(subscribe,()=>dataStore.foregroundScope(actor),()=>null);
 const [draft,setDraft]=useState<ProductionCenterFilter>({}),[filters,setFilters]=useState<ProductionCenterFilter>({});
 const [view,setView]=useState<View>('attention'),[data,setData]=useState<Snapshot>(),[options,setOptions]=useState<Snapshot>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[reload,setReload]=useState(0),[selected,setSelected]=useState<string>();
 const loading=useRef<AbortController|null>(null);
 const [more,setMore]=useState(false);
 const filterKey=JSON.stringify(filters);
 const current=authority&&data?.authority===authority&&data.filter===filterKey?data.value:undefined;
 const available=authority&&options?.authority===authority?options.value:undefined;
 const valid=()=>!!authority&&authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===authority;
 async function load(cursor?:string){
  if(!valid()||loading.current)return;
  const controller=new AbortController();loading.current=controller;setBusy(true);setError('');
  if(!cursor){setData(undefined);setSelected(undefined);}
  const params=new URLSearchParams();for(const [name,value] of Object.entries(filters))if(value)params.set(name,value);
  if(cursor)params.set('cursor',cursor);
  try{
   const value=await apiFetch<ProductionCenterPage>(path+'?'+params,{cache:'no-store',signal:controller.signal});
   if(controller.signal.aborted||!valid()||value.scope.userId!==actor||value.scope.dbId!==dataStore.workspaceDatabase(actor))return;
   const merged=cursor&&current?[...new Map([...current.items,...value.items].map(item=>[productionRecordKey(item.ref),item])).values()]:value.items;
   setData({authority:authority!,filter:filterKey,value:{...value,items:merged}});
   setOptions({authority:authority!,filter:filterKey,value});
  }catch(err){if(!controller.signal.aborted&&valid()){setData(undefined);setOptions(undefined);setError(err instanceof Error?err.message:'تعذّر تحميل مركز الإنتاج.');}}
  finally{if(loading.current===controller){loading.current=null;setBusy(false);}}
 }
 useEffect(()=>{
  loading.current?.abort();loading.current=null;setData(undefined);setError('');setBusy(false);setSelected(undefined);
  if(authority)void load();
  return ()=>{loading.current?.abort();loading.current=null;};
 },[authority,actor,filterKey,reload]);
 const items=current?.items??[];
 const grouped=useMemo(()=>stageEntries.map(([key,label])=>({key,label,items:items.filter(row=>row.stage===key)})).filter(group=>group.items.length),[items]);
 const dates=items.filter(item=>item.dueAt).sort((a,b)=>a.dueAt!.localeCompare(b.dueAt!));
 const taskEvidence=items.filter(row=>row.ref.kind==='tasks').flatMap(row=>row.insight?.evidence?[row.insight.evidence]:[]);
 const metrics=summarizeProductionEvidence(taskEvidence);
 const durations=([['مدة الدورة',metrics.turnaround],['انتظار العمل',metrics.queue],['انتظار المراجعة',metrics.review],['التوقف',metrics.blocked]] as const).filter(([,m])=>m.count>0);
 const demand=(['tasks','productionCards'] as const).map(kind=>({kind,...items.filter(row=>row.ref.kind===kind).reduce((sum,row)=>{
   const d=row.insight?.demand;return d?{known:sum.known+d.known,unknown:sum.unknown+d.unknown,minutes:sum.minutes+d.minutes}:sum;
 },{known:0,unknown:0,minutes:0})})).filter(d=>d.known+d.unknown>0);
 const set=(k:keyof ProductionCenterFilter,v:string)=>setDraft(old=>({...old,[k]:v||undefined}));
 const users=available?apiService.getUsers().filter(user=>user.isActive&&!user.deletedAt&&(!user.stationId||available.stations.some(s=>s.id===user.stationId))):[];
 const stationName=(id?:string)=>available?.stations.find(s=>s.id===id)?.name;
 const departmentName=(id?:string)=>available?.departments.find(d=>d.id===id)?.name;
 const zone=apiService.getSettings().defaultTimezone;
 const [now,setNow]=useState(Date.now);
 useEffect(()=>{
   if(!current||(view!=='attention'&&view!=='upcoming'))return;
   const update=()=>setNow(Date.now());
   update();
   const timer=window.setInterval(update,30000);
   return ()=>window.clearInterval(timer);
 },[current,view]);
 const {interventions,upcoming,paused}=useMemo(()=>productionAttention(items,now,zone),[items,now,zone]);
 const fallback=view==='attention'&&!interventions.length&&!paused.length&&items.length>0;
 const dateText=(date:string)=>{
   if(/^\d{4}-\d{2}-\d{2}$/.test(date))return arabicDate(date);
   const instant=new Date(date);
   return Number.isFinite(instant.getTime())?arabicDate(stationWorkDay(instant,zone))+' · '+stationWorkTime(instant,zone):'موعد غير محدد';
 };
 const itemStatus=(item:ProductionCenterItem)=>item.ref.kind==='requests'?requestStatusName(item.status):item.ref.kind==='productionCards'?(CARD_STATUSES.find(s=>s.id===item.status)?.name||item.status):statusLabel(item.status,statusKind[item.ref.kind as keyof typeof statusKind]);
 const navigate=(event:React.MouseEvent<HTMLAnchorElement>,url:string)=>{if(event.button===0&&!event.metaKey&&!event.ctrlKey&&!event.shiftKey&&!event.altKey){event.preventDefault();onNavigate(url);}};
 function row(item:ProductionCenterItem){
  const id=productionRecordKey(item.ref);
  return <li key={id} className="min-w-0 px-3 py-2.5">
    <a href={item.path} onClick={e=>navigate(e,item.path)} className="flex min-h-11 items-center justify-between gap-2 text-sm font-semibold text-blue-800 hover:underline">
      <span className="min-w-0 wrap-anywhere">{item.title}</span><ArrowUpLeft size={15} aria-hidden className="shrink-0"/>
    </a>
    <p className="flex flex-wrap gap-x-2 gap-y-1 text-xs text-slate-600">
      <span>{PRODUCTION_RECORD_LABELS[item.ref.kind]}</span>{item.status&&<span className="rounded-md bg-slate-100 px-1.5 py-0.5 font-semibold text-slate-700">{itemStatus(item)}</span>}
      {stationName(item.stationId)&&<span>{stationName(item.stationId)}</span>}{departmentName(item.departmentId)&&<span>{departmentName(item.departmentId)}</span>}
    </p>
    {item.owner&&<p className="mt-1 text-xs text-slate-700">المسؤول: {item.owner.name}</p>}
    {item.dueAt&&<p className="mt-1 flex items-center gap-1 text-xs text-slate-700"><CalendarDays size={13} aria-hidden/>{dateText(item.dueAt)}</p>}
    {item.insight&&<div className="mt-1 space-y-1 text-xs text-slate-600">
      {item.insight.blocked&&<p className="font-semibold text-amber-800">متوقف{item.insight.blockerOwner?' · '+item.insight.blockerOwner.name:''}</p>}
      {!!item.insight.dependencies?.length&&<p>اعتماد على: {item.insight.dependencies.map(d=>d.title).join('، ')}</p>}
      {item.insight.template&&<p>القالب: {item.insight.template}</p>}
      {item.insight.deliverables!==undefined&&<p>مخرجات مسجلة: {item.insight.deliverables}</p>}
      {item.insight.milestones?.map((step,i)=><p key={i}>{step.title} · {step.status||'غير محدد'}{step.owner?' · '+step.owner.name:''}{step.deadline?' · '+step.deadline.slice(0,10):''}</p>)}
      {item.insight.milestonesPartial&&<p>المراحل الظاهرة محدودة بالنطاق.</p>}
      {item.insight.asRun&&<p>سجل تشغيل الراندون: {item.insight.asRun.recorded} / {item.insight.asRun.planned} (ليس إثبات بث خارجي)</p>}
    </div>}
    <button type="button" aria-expanded={selected===id} className="min-h-11 text-xs font-semibold text-blue-800 hover:underline" onClick={()=>setSelected(v=>v===id?undefined:id)}> {selected===id?'إخفاء العناصر المرتبطة':'عرض العناصر المرتبطة'}</button>
    {selected===id&&<RelatedProductionPanel source={item.ref} initiallyOpen/>}
  </li>;
 }
 const scope=available?[
   filters.kind&&PRODUCTION_RECORD_LABELS[filters.kind],
   available.stations.find(s=>s.id===filters.station)?.name,available.departments.find(s=>s.id===filters.department)?.name,
   users.find(u=>u.id===filters.owner)?.fullName,available.topics.find(t=>t.id===filters.topic)?.title,filters.q
 ].filter(Boolean):[];
 const changed=Object.keys({...filters,...draft}).some(k=>filters[k as keyof ProductionCenterFilter]!==draft[k as keyof ProductionCenterFilter]);
 const detailProps={dateText,itemStatus,navigate,stationName,departmentName};
 return <section dir="rtl" className="mx-auto min-w-0 max-w-7xl space-y-2 sm:space-y-3" aria-labelledby="production-center-title">
  <header className="flex flex-wrap items-center justify-between gap-1">
    <div><h1 id="production-center-title" className="text-xl font-bold text-slate-900">مركز الإنتاج</h1></div>
    <a href="/work-calendar" onClick={e=>navigate(e,'/work-calendar')} className={btn}><CalendarDays size={17} aria-hidden/>تقويم العمل</a>
  </header>
  <form className="space-y-2 rounded-xl border border-slate-200 bg-white p-2 sm:p-3" onSubmit={e=>{e.preventDefault();setFilters({...draft});setMore(false);setReload(n=>n+1);}}>
    <div className="flex flex-wrap items-end gap-2">
      <div className="min-w-0 flex-1">
      <label className="grid gap-1 text-xs font-semibold">محدد العمل (اختياري)<select className={field} value={draft.topic||''} onChange={e=>set('topic',e.target.value)}><option value="">كل الموضوعات ومن دون محدد</option>{available?.topics.map(t=><option key={t.id} value={t.id}>{t.title}</option>)}</select></label>
      </div>
      <button type="button" aria-expanded={more} className={btn} onClick={()=>setMore(!more)}>المرشحات</button>
    </div>
    <div hidden={!more}>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2 lg:grid-cols-3">
      <label className="grid gap-1 text-xs font-semibold">نوع المادة<select className={field} value={draft.kind||''} onChange={e=>set('kind',e.target.value)}><option value="">كل الأنواع المتاحة</option>{available?.kinds.map(k=><option key={k} value={k}>{PRODUCTION_RECORD_LABELS[k]}</option>)}</select></label>
      <label className="grid gap-1 text-xs font-semibold">المحطة<select className={field} value={draft.station||''} onChange={e=>set('station',e.target.value)}><option value="">كل المحطات المتاحة</option>{available?.stations.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
      <label className="grid gap-1 text-xs font-semibold">القسم<select className={field} value={draft.department||''} onChange={e=>set('department',e.target.value)}><option value="">كل الأقسام المتاحة</option>{available?.departments.map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
      <label className="grid gap-1 text-xs font-semibold">المسؤول<UserNameSelect className={field} value={draft.owner||''} onChange={e=>set('owner',e.target.value)}><option value="">كل المسؤولين المتاحين</option>{users.map(u=><option key={u.id} value={u.id}>{u.fullName}</option>)}</UserNameSelect></label>
      <label className="grid gap-1 text-xs font-semibold">بحث في العنوان أو المسؤول<input type="search" className={field} value={draft.q||''} onChange={e=>set('q',e.target.value)}/></label>
      </div>
    </div>
    {current&&<p className="text-xs text-slate-700 wrap-anywhere">النطاق المطبّق · {scope.join(' · ') || (Object.values(filters).some(Boolean)?'محدّد':'كل السجلات المتاحة')}</p>}
    {changed&&<p className="text-xs text-amber-800">تغييرات لم تُطبّق بعد.</p>}
    {draft.topic&&<p className="text-xs text-slate-600">تظهر السجلات المرتبطة مباشرة بالمحدد.</p>}
    {available?.topicsPartial&&<p className="text-xs text-slate-600">للمزيد، افتح صفحة المحددات.</p>}
    <div className="flex flex-wrap items-center gap-2">
      <button type="submit" className={primary} disabled={!authority||busy}><Search size={16} aria-hidden className="max-sm:hidden"/>عرض النتائج</button>
      <button type="button" className={btn} onClick={()=>{setDraft({});setFilters({});setReload(n=>n+1);}} disabled={!authority||busy}>مسح المرشحات</button>
      <button type="button" aria-label="تحديث" className={btn+' ms-auto'} onClick={()=>setReload(n=>n+1)} disabled={!authority||busy}><RefreshCw size={16} aria-hidden/><span className="hidden sm:inline">تحديث</span></button>
    </div>
  </form>
  {!authority&&<p role="status" className="rounded-lg border border-slate-200 bg-white p-3 text-sm">يتطلب مركز الإنتاج اتصالًا بالخادم. لا تعرض البيانات المخزنة كمؤشرات حالية.</p>}
  {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error}</p>}
  {busy&&!current&&<p role="status" className="text-sm text-slate-600">جارٍ قراءة السجلات المتاحة…</p>}
  {current&&<>
    <div className="space-y-1 rounded-xl border border-slate-200 bg-white p-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p role="status" className="text-sm font-semibold text-slate-900">السجلات المعروضة: <bdi>{items.length}</bdi>{!current.complete?' · نتائج جزئية':''}</p>
        <div className="flex min-w-0 max-w-full gap-1 overflow-x-auto pb-1" role="group" aria-label="طريقة عرض الإنتاج">
          {([['attention','ما يحتاج إلى تدخل',interventions.length],['upcoming','الساعتان القادمتان',upcoming.length],['stage','مراحل العمل'],['records','العناصر'],['dates','المواعيد']] as const).map(([k,label,count])=>
            <button type="button" key={k} aria-label={label} aria-pressed={view===k} onClick={()=>setView(k)}
              className={'shrink-0 '+(view===k?btnBase+' border-blue-200 bg-blue-50 text-blue-800':btn)}>
              {label}{count!==undefined&&<bdi className="ms-1 tabular-nums">{count}</bdi>}
            </button>)}
        </div>
      </div>
      <details>
      <summary className="min-h-11 cursor-pointer content-center rounded-md px-1 text-xs font-semibold text-blue-700 hover:bg-slate-50 motion-safe:transition-colors">تحليل الزمن والجهد</summary>
      <p className="text-xs text-slate-600">الحالات من سجلات المصدر، والأعداد تخص المعروض فقط ولا تمثل عدد مواد البث الفعلية.</p>
      {!!grouped.length&&<div className="flex flex-wrap gap-2 py-2">{grouped.map(g=><span key={g.key} className="rounded-md bg-slate-50 px-2 py-1 text-xs text-slate-700">{g.label} · <bdi>{g.items.length}</bdi></span>)}</div>}
      {(durations.length||metrics.effort.paired||metrics.deadlines.known||metrics.firstReview.eligible||metrics.rework.known)>0&&<dl className="grid gap-2 border-t border-slate-200 pt-2 text-xs sm:grid-cols-2 lg:grid-cols-4">
        {durations.map(([name,m])=><div key={name}><dt className="text-slate-600">{name} · عينة {m.count}</dt><dd className="font-bold tabular-nums">{m.median} د · P95 {m.p95} د</dd></div>)}
        {metrics.effort.paired>0&&<div><dt className="text-slate-600">الوقت المخطط / المسجل · {metrics.effort.paired}</dt><dd className="font-bold">{metrics.effort.planned} / {metrics.effort.actual} دقيقة</dd></div>}
        {metrics.deadlines.known>0&&<div><dt className="text-slate-600">الموعد المعلوم</dt><dd className="font-bold">متأخرة {metrics.deadlines.late} من {metrics.deadlines.known}</dd></div>}
        {metrics.firstReview.eligible>0&&<div><dt className="text-slate-600">قبول من أول مراجعة</dt><dd className="font-bold">{metrics.firstReview.accepted} من {metrics.firstReview.eligible}</dd></div>}{metrics.rework.known>0&&<div><dt className="text-slate-600">الإرجاع · عينة {metrics.rework.known}</dt><dd className="font-bold">{metrics.rework.count}</dd></div>}
      </dl>}
      {demand.length>0&&<div className="space-y-1 border-t border-slate-200 pt-2 text-xs text-slate-700"><p className="font-semibold">الجهد المتبقي التقديري · لا يجمع بين المهام والتكليفات</p>{demand.map(d=><p key={d.kind}>{d.kind==='tasks'?'المهام':'خطوات التكليف'}: {d.known?d.minutes+' دقيقة':'غير مقدر'} · تقدير {d.known} · غير مقدر {d.unknown}</p>)}</div>}
      </details>
    </div>
    {!items.length&&<p className="rounded-lg border border-slate-200 bg-white p-4 text-sm text-slate-600">{current.complete?'لا توجد سجلات مطابقة للمحددات الحالية.':'لم تظهر نتائج في الدفعة المقروءة، تابع البحث.'}</p>}
    {view==='attention'&&items.length>0&&<>
      {interventions.length>0?<ProductionAttentionList key="attention" rows={interventions} label="ما يحتاج إلى تدخل" {...detailProps}/>:
        <p className="text-xs text-slate-600">لم يظهر ما يستدعي التدخل في السجلات المعروضة.{fallback?' تظهر مراحل العمل أدناه.':''}</p>}
      {paused.length>0&&<><h2 className="text-sm font-bold">برامج متوقفة مؤقتًا</h2>
        <ProductionAttentionList key="paused" rows={paused} label="برامج متوقفة مؤقتًا" {...detailProps}/></>}
    </>}
    {view==='upcoming'&&items.length>0&&(upcoming.length?<ProductionAttentionList key="upcoming" rows={upcoming} label="الساعتان القادمتان" {...detailProps}/>:
      <p className="text-sm text-slate-600">لا توجد مواعيد محددة بالساعة خلال الساعتين القادمتين في السجلات المعروضة.</p>)}
    {(view==='stage'||fallback)&&<div className="grid min-w-0 gap-3 lg:grid-cols-2 xl:grid-cols-3">{grouped.map(g=><section key={g.key} className="min-w-0 self-start overflow-hidden rounded-xl border border-slate-200 bg-white">
      <h2 className="flex justify-between gap-2 border-b border-slate-200 bg-slate-50 px-3 py-2 text-sm font-bold">{g.label}<bdi>{g.items.length}</bdi></h2><ul className="divide-y divide-slate-200">{g.items.map(row)}</ul></section>)}</div>}
    {view==='records'&&items.length>0&&<ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">{items.map(row)}</ul>}
    {view==='dates'&&(dates.length?<ul className="divide-y divide-slate-200 rounded-xl border border-slate-200 bg-white">{dates.map(row)}</ul>:<p className="text-sm text-slate-600">لا توجد مواعيد صريحة في السجلات المعروضة.</p>)}
    {current.nextCursor&&<button type="button" className={btn+' w-full'} disabled={busy} onClick={()=>void load(current.nextCursor)}>{busy?'جارٍ القراءة…':'عرض المزيد من السجلات'}</button>}
  </>}
 </section>;
}
