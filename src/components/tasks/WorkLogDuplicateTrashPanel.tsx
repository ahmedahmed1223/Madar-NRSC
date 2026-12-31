import { useEffect,useRef,useState,useSyncExternalStore,type FormEvent } from 'react';
import { Trash2,ArchiveRestore,RefreshCw,ChevronRight,ChevronLeft } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { arabicDate } from '../../shared/dates';
import { TrashLink } from '../layout/SectionTrashLink';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { SkeletonRows } from '../common/SkeletonRows';
import { useOnlineStatus } from '../../hooks/useOnlineStatus';

type Item={id:string;version:number;kind:'ordinary'|'duplicate';status:'recorded'|'pending'|'returned';workDate:string;deletedAt:string;title:string;
 employeeId:string;employeeName:string;departmentId:string;stationId?:string;deletedBy:string;deletedByName?:string;reason:string|null;originalId?:string;originalVersion?:number;originalTitle?:string;canRestore:boolean};
type Option={id:string;name:string};
type Response={items:Item[];options:{employees:(Option&{departmentId:string;stationId:string})[];departments:Option[];stations:Option[];partial:boolean};retentionDays:number;complete:boolean;nextCursor?:string};
const subscribe=(notify:()=>void)=>dataStore.subscribe(()=>notify());
const button='inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50';
const input='min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-3 text-sm';
const panel='rounded-2xl border border-slate-200 bg-white p-3 sm:p-5 shadow-2xs';
const endpoint='/api/v1/work-log/trash';
const statuses={recorded:'مسجّل',pending:'بانتظار المراجعة',returned:'معاد للتعديل'};
const initial={employeeId:'',departmentId:'',stationId:'',from:'',to:'',kind:''};
export function WorkLogTrashSection({onOpen}:{onOpen:(path:string)=>void}){
  const actor=authClient.getSession()?.user.id,{isOnline}=useOnlineStatus();
  const scope=useSyncExternalStore(subscribe,()=>actor?dataStore.foregroundScope(actor):null,()=>null);
  const [reload,setReload]=useState(0),[cursors,setCursors]=useState<(string|undefined)[]>([undefined]);
  const [draft,setDraft]=useState(initial),[filters,setFilters]=useState(initial);
  const [data,setData]=useState<{scope:string;key:string;value:Response}>(),[selected,setSelected]=useState<Item>();
  const [reason,setReason]=useState(''),[error,setError]=useState(''),[notice,setNotice]=useState(''),[busy,setBusy]=useState(false);
  const submitting=useRef(false),cursor=cursors.at(-1);
  const key=JSON.stringify([scope,filters,cursor,reload]);
  const scoped=scope&&data?.scope===scope?data.value:undefined;
  const current=scoped&&data?.key===key?scoped:undefined;
  const permitted=!!scope&&isOnline;
  useEffect(()=>{
    setError('');setSelected(undefined);setReason('');
    if(!permitted||!actor||!scope)return;
    const abort=new AbortController();
    const params=new URLSearchParams(Object.entries(filters).filter(([,v])=>!!v));if(cursor)params.set('cursor',cursor);
    apiFetch<Response>(endpoint+'?'+params,{cache:'no-store',signal:abort.signal})
      .then(value=>{if(!abort.signal.aborted&&authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===scope)setData({scope,key,value});})
      .catch(err=>{if(!abort.signal.aborted)setError(err instanceof Error?err.message:'تعذّر قراءة سلة المحذوفات.');});
    return()=>abort.abort();
  },[permitted,actor,scope,key,cursor,filters]);
  useEffect(()=>{setData(undefined);setCursors([undefined]);setDraft(initial);setFilters(initial);setNotice('');},[scope]);
  const refresh=()=>{setCursors([undefined]);setReload(n=>n+1);};
  async function restore(event:FormEvent){
    event.preventDefault();
    if(!permitted||!actor||!scope||!selected?.canRestore||reason.trim().length<3||submitting.current||
      !current?.items.some(item=>item.id===selected.id&&item.version===selected.version)||
      authClient.getSession()?.user.id!==actor||dataStore.foregroundScope(actor)!==scope)return;
    submitting.current=true;setBusy(true);setError('');
    try{
      await apiFetch('/api/v1/work-log/entries/'+encodeURIComponent(selected.id)+'/restore',{method:'POST',json:{
        version:selected.version,originalVersion:selected.originalVersion,reason:reason.trim()}});
      if(authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===scope){setNotice('تمت استعادة الإنجاز نفسه دون تغيير حالته السابقة.');void dataStore.pull();refresh();}
    }catch(err){if(authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===scope)setError(err instanceof Error?err.message:'تعذّر تأكيد الاستعادة.');}
    finally{submitting.current=false;setBusy(false);}
  }
  const opts=scoped?.options;
  const lookup=(entries:Option[]|undefined,id?:string)=>entries?.find(n=>n.id===id)?.name??id??'غير محدد';
  const choices=(kind:'stationId'|'departmentId'|'employeeId',options:Option[])=><select className={input} value={draft[kind]} onChange={e=>setDraft(v=>({...v,[kind]:e.target.value}))}><option value="">الكل</option>{options.map(o=><option key={o.id} value={o.id}>{o.name}</option>)}</select>;
  return <section data-midone-admin="trash" aria-labelledby="work-log-trash-title" className="mx-auto w-full max-w-6xl space-y-4">
    <header data-midone-admin-heading className={panel+' flex flex-wrap items-start justify-between gap-3'}><div><h1 id="work-log-trash-title" className="text-xl font-bold text-slate-900 flex items-center gap-2"><Trash2 className="size-5 text-blue-700" aria-hidden/>محذوفات إنجازات العمل</h1><p className="mt-1 text-sm text-slate-600">الحذف العادي والمكرر خلال {scoped?.retentionDays??30} يومًا، ضمن صلاحيات حسابك فقط.</p><div className="mt-2 flex flex-wrap gap-2"><TrashLink path="/trash" onOpen={onOpen} className={button}>كل سلال المحذوفات</TrashLink><TrashLink path="/work-log" onOpen={onOpen} className={button}>سجل العمل</TrashLink></div></div><button type="button" className={button} disabled={!permitted||busy} onClick={refresh}><RefreshCw size={16} aria-hidden/>تحديث</button></header>
    <form className={panel+' grid gap-3 sm:grid-cols-2 lg:grid-cols-3'} onSubmit={e=>{e.preventDefault();if(draft.from&&draft.to&&draft.from>draft.to)return;setFilters({...draft});refresh();}}>
      <label className="grid gap-1 text-sm">المحطة{choices('stationId',opts?.stations??[])}</label>
      <label className="grid gap-1 text-sm">القسم{choices('departmentId',opts?.departments??[])}</label>
      <label className="grid gap-1 text-sm">الموظف{choices('employeeId',opts?.employees.filter(e=>(!draft.departmentId||e.departmentId===draft.departmentId)&&(!draft.stationId||e.stationId===draft.stationId))??[])}</label>
      <label className="grid gap-1 text-sm">من تاريخ الحذف<GregorianDateField type="date" className={input} value={draft.from} onChange={e=>setDraft(v=>({...v,from:e.target.value}))}/></label>
      <label className="grid gap-1 text-sm">إلى تاريخ الحذف<GregorianDateField type="date" className={input} value={draft.to} min={draft.from||undefined} onChange={e=>setDraft(v=>({...v,to:e.target.value}))}/></label>
      <label className="grid gap-1 text-sm">نوع الحذف<select className={input} value={draft.kind} onChange={e=>setDraft(v=>({...v,kind:e.target.value}))}><option value="">الكل</option><option value="ordinary">عادي</option><option value="duplicate">مكرر</option></select></label>
      <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-3"><button type="submit" className={button+' text-blue-800'} disabled={busy||!permitted}>تطبيق التصفية</button><button className={button} type="button" onClick={()=>{setDraft(initial);setFilters(initial);refresh();}}>إعادة ضبط</button>{opts?.partial&&<span className="text-xs text-slate-600">قائمة الموظفين جزئية.</span>}</div>
    </form>
    {!permitted&&<p role="status" className={panel}>اتصل بالخادم لإدارة السلة. لا يتم حفظها دون اتصال.</p>}
    {notice&&current&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}
    {error&&<p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-900">{error}</p>}
    {permitted&&!current&&!error&&<SkeletonRows label="جارٍ قراءة المحذوفات…" rows={4}/>}
    {current&&<div className={panel+' space-y-3'}>
      <p className="text-xs text-slate-600">تُستعاد السجلات المثبتة غير المعتمدة فقط؛ لا حذف نهائي من هذه الفئة ولا استعادة عند التكرار.</p>
      {!current.items.length&&<p role="status" className="py-4 text-sm">{current.complete?'لا توجد إنجازات مثبتة تطابق المرشحات.':'لا توجد نتائج في هذه الدفعة؛ يمكنك متابعة الصفحات.'}</p>}
      <ul className="divide-y divide-slate-200">{current.items.map(item=><li key={item.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto] break-words">
        <div><h2 className="font-bold text-slate-900">{item.title}</h2><p className="text-sm text-slate-600">{item.employeeName} · {lookup(opts?.departments,item.departmentId)} · {lookup(opts?.stations,item.stationId)}</p><p className="text-sm text-slate-600">{arabicDate(item.workDate)} · {statuses[item.status]} · حُذف {arabicDate(item.deletedAt.slice(0,10))} بواسطة {item.deletedByName||item.deletedBy||'غير معروف'}</p>
          <p className="text-sm"><strong>{item.kind==='duplicate'?'حذف مكرر':'حذف عادي'}:</strong> {item.reason??'لم يُسجل سبب'}</p>
          {item.kind==='duplicate'&&<p className="text-xs text-slate-600">{item.originalTitle?'الأصل الباقي: '+item.originalTitle:'الأصل غير متاح ضمن نطاقك.'}</p>}
          {!item.canRestore&&<p className="text-xs text-amber-800">الاستعادة غير متاحة: الدليل أو النطاق أو الصلاحية لا تكفي.</p>}
        </div>{item.canRestore&&<button type="button" className={button+' self-start text-blue-800'} disabled={busy} onClick={()=>{setSelected(item);setReason('');setError('');}}><ArchiveRestore size={16} aria-hidden/> استعادة</button>}
      </li>)}</ul>
      {selected&&current.items.some(item=>item.id===selected.id&&item.version===selected.version)&&<form className="space-y-3 rounded-xl border border-blue-200 p-3" onSubmit={restore}>
        <h3 className="font-bold">تأكيد استعادة «{selected.title}»</h3><p className="text-sm text-slate-600">سيعود السجل بحالته السابقة ({statuses[selected.status]}) دون اعتماد تلقائي.{selected.originalTitle?' يبقى الأصل «'+selected.originalTitle+'» دون تغيير.':''}</p>
        <label className="grid gap-1 text-sm font-semibold">سبب الاستعادة<textarea className={input+' min-h-20 py-2'} value={reason} maxLength={500} onChange={e=>setReason(e.target.value)} disabled={busy}/></label>
        <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy||reason.trim().length<3||!permitted} className="min-h-11 rounded-lg bg-blue-700 px-4 font-bold text-white disabled:opacity-50">{busy?'جارٍ التحقق…':'تأكيد الاستعادة'}</button><button type="button" disabled={busy} className={button} onClick={()=>setSelected(undefined)}>إلغاء</button></div>
      </form>}
      <nav className="flex flex-wrap items-center gap-2" aria-label="صفحات المحذوفات"><span className="text-sm">صفحة {cursors.length} · {current.items.length} سجلات</span><button type="button" className={button} disabled={busy||cursors.length===1} onClick={()=>setCursors(v=>v.slice(0,-1))}><ChevronRight size={16}/>السابق</button><button type="button" className={button} disabled={busy||!current.nextCursor} onClick={()=>setCursors(v=>[...v,current.nextCursor])}>التالي<ChevronLeft size={16}/></button></nav>
    </div>}
  </section>;
}
