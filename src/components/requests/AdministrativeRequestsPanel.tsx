import React,{useEffect,useState,useSyncExternalStore} from 'react';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { confirmUnsavedDiscard } from '../../hooks/useUnsavedChangesGuard';
import { Modal } from '../common/Modal';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { authClient } from '../../services/authClient';
import { apiService } from '../../services/api';
import { newId } from '../../shared/ids';
import { departmentsAtStation,departmentsOf,departmentIdOf } from '../../shared/departments';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { statusLabel } from '../../shared/labels';
import { stationName,stationsOf } from '../../shared/stations';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import type { User } from '../../types';
const endpoint='/api/v1/administrative-requests';
const field='block min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
const button='min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 disabled:opacity-50';
const primary='min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-semibold text-white disabled:opacity-50';
const states:Record<string,string>={PENDING:'بانتظار المراجعة',APPROVED:'موافقة إدارية',RETURNED:'أعيد للتعديل',REJECTED:'مرفوض',DISPATCHED:'تمت الإحالة للتنفيذ'};
type Category={id:string;name:string;stationId:string;departmentId:string;reviewerId:string;enabled:boolean};
type Item={id:string;version:number;categoryName:string;stationId:string;details:string;requesterName:string;review:{state:string;reason?:string;history:{state:string;at:string;reason?:string}[]};mayReview:boolean;mayEdit:boolean;mayDispatch:boolean;dispatched:boolean;dispatchKind?:'PERSON'|'DEPARTMENT';taskId?:string;taskStatus?:string;createdAt:string};
type Result={categories:Category[];configuration?:Category[];items:Item[];complete:boolean;nextCursor?:string};
function Action({item,refresh,users}:{item:Item;refresh:()=>void;users:User[]}){
 const [mode,setMode]=useState<'review'|'revise'|'dispatch'|null>(null),[value,setValue]=useState(''),[decision,setDecision]=useState('APPROVED'),[recipient,setRecipient]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const settings=apiService.getSettings(),departments=departmentsOf(settings);
 const eligible=users.filter(u=>u.stationId===item.stationId&&u.isActive!==false&&!u.deletedAt&&RbacService.hasPermission(u,'tasks.view'));
 const poolDepartments=settings.taskWorkflow?.allowSelfClaim?departmentsAtStation(item.stationId,departments).filter(d=>!d.archived&&eligible.some(u=>departmentIdOf(u,departments)===d.id&&!assignedWorkOnly(p=>RbacService.hasPermission(u,p)))):[];
 const open=(m:typeof mode)=>{setMode(m);setValue(m==='revise'?item.details:'');setRecipient('');setError('');};
 const submit=async(e:React.FormEvent)=>{e.preventDefault();if(!mode||busy||!value.trim())return;setBusy(true);setError('');try{
   const body=mode==='review'?{version:item.version,decision,reason:value}:mode==='revise'?{version:item.version,details:value}:{version:item.version,...(recipient.startsWith('dept:')?{departmentId:recipient.slice(5)}:{recipientId:recipient}),brief:value};
   await apiFetch(endpoint+'/'+encodeURIComponent(item.id)+'/'+mode,{method:'POST',json:body});setMode(null);setValue('');refresh();
 }catch(err){setError(err instanceof Error?err.message:'تعذر تنفيذ الإجراء.');}finally{setBusy(false);}};
 return <>
  <div className="flex flex-wrap gap-2">{item.mayReview&&item.review.state==='PENDING'&&<button className={button} onClick={()=>open('review')}>مراجعة الطلب</button>}{item.mayEdit&&<button className={button} onClick={()=>open('revise')}>تعديل وإعادة إرسال</button>}{item.mayDispatch&&<button className={primary} onClick={()=>open('dispatch')}>إحالة إلى مهمة</button>}{item.taskId&&<button className={button} onClick={()=>navigateTo.emit('/tasks/'+encodeURIComponent(item.taskId!))}>فتح المهمة الأصلية</button>}</div>
  {mode&&<form onSubmit={submit} className="space-y-3 rounded-xl border border-slate-200 bg-white p-3">
   {mode==='review'&&<label className="block text-sm font-semibold">القرار الإداري<select className={field} value={decision} onChange={e=>setDecision(e.target.value)}><option value="APPROVED">موافقة إدارية</option><option value="RETURNED">إرجاع للتعديل</option><option value="REJECTED">رفض</option></select></label>}
   {mode==='dispatch'&&<><p className="text-sm leading-relaxed text-slate-600">يُنشأ تكليف واحد. اكتب موجز التنفيذ دون التفاصيل الشخصية. الإحالة لقائمة القسم (إن كانت مفعلة) يستلمها أحد أعضائه، ولا تعني الإنجاز.</p><label className="block text-sm font-semibold">المنفذ<select className={field} required value={recipient} onChange={e=>setRecipient(e.target.value)}><option value="">اختر موظفًا أو قائمة قسم</option>{eligible.map(u=><option key={u.id} value={u.id}>{u.fullName}</option>)}{poolDepartments.length>0&&<optgroup label="قوائم الأقسام للاستلام">{poolDepartments.map(d=><option key={d.id} value={'dept:'+d.id}>{d.name} · يستلمها أحد الأعضاء</option>)}</optgroup>}</select></label></>}
   <label className="block text-sm font-semibold">{mode==='review'?'سبب القرار':mode==='revise'?'تفاصيل الطلب':'موجز التنفيذ'}<textarea className={field} rows={3} required maxLength={mode==='revise'?4000:1000} value={value} onChange={e=>setValue(e.target.value)}/></label>
   {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
   <div className="flex flex-wrap gap-2"><button disabled={busy} className={primary}>{busy?'جارٍ الحفظ…':mode==='dispatch'?'تأكيد إنشاء التكليف':'تأكيد الإجراء'}</button><button type="button" disabled={busy} className={button} onClick={()=>setMode(null)}>إلغاء</button></div>
  </form>}
 </>;
}
export function AdministrativeRequestCategoryConfig({entries,refresh,users}:{entries:Category[];refresh:()=>void;users:User[]}){
 const settings=apiService.getSettings(),stations=stationsOf(settings),departments=departmentsOf(settings);
 const empty=()=>({id:newId('admin-category'),name:'',stationId:'',departmentId:'',reviewerId:'',enabled:true});
 const [draft,setDraft]=useState<Category>(empty),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const baseline=entries.find(c=>c.id===draft.id),dirty=baseline?JSON.stringify(baseline)!==JSON.stringify(draft):!!(draft.name||draft.stationId||draft.departmentId||draft.reviewerId);
 const discard=()=>{if(!busy){setDraft(baseline??empty());setError('');}};
 useSettingsFormGuard(dirty,busy,discard);
 const choose=async(next:Category)=>{if(!busy&&await confirmUnsavedDiscard(dirty)){setDraft(next);setError('');}};
 const fieldChange=(patch:Partial<Category>)=>setDraft(old=>({...old,...patch}));
 const submit=async(e:React.FormEvent)=>{e.preventDefault();if(busy)return;setBusy(true);setError('');try{await apiFetch(endpoint+'/categories',{method:'POST',json:draft});setDraft(empty());refresh();}catch(err){setError(err instanceof Error?err.message:'تعذر الحفظ.');}finally{setBusy(false);}};
 return <details className="rounded-xl border border-slate-200 bg-white p-3"><summary className="cursor-pointer font-semibold text-slate-900">إعداد الفئات والمراجعين</summary><p className="mt-2 text-sm text-slate-600">اختر قسم الإدارة والمراجع لكل محطة. لا يمنح الإعداد صلاحيات جديدة. لتغيير المراجع، احسم الطلبات المعلقة والمعادة ثم عطّل الفئة وأنشئ أخرى. الموافقة دون إحالة لا تمنع التعطيل؛ الإحالة لاحقًا تتطلب إعادة التفعيل.</p>
 <div className="my-2 flex flex-wrap gap-2">{entries.map(c=><button key={c.id} className={button} type="button" disabled={busy} onClick={()=>void choose(c)}>{c.name} · {stationName(stations,c.stationId)} · {c.enabled?'مفعلة':'معطلة'}</button>)}</div>
 <form onSubmit={submit} className="grid gap-3 sm:grid-cols-2"><datalist id="admin-request-categories">{['دعم إداري','زيارة اجتماعية','صيانة','مستلزمات','تنسيق'].map(name=><option key={name} value={name}/>)}</datalist>
 <label className="text-sm font-semibold">اسم الفئة<input disabled={busy} required list="admin-request-categories" maxLength={80} className={field} value={draft.name} onChange={e=>fieldChange({name:e.target.value})}/></label>
 <label className="text-sm font-semibold">المحطة<select disabled={busy||!!baseline} required className={field} value={draft.stationId} onChange={e=>fieldChange({stationId:e.target.value,departmentId:'',reviewerId:''})}><option value="">اختر محطة</option>{stations.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>
 <label className="text-sm font-semibold">قسم الإدارة الفعلي<select disabled={busy||!!baseline} required className={field} value={draft.departmentId} onChange={e=>fieldChange({departmentId:e.target.value,reviewerId:''})}><option value="">اختر القسم</option>{departmentsAtStation(draft.stationId,departments).filter(d=>!d.archived).map(d=><option key={d.id} value={d.id}>{d.name}</option>)}</select></label>
 <label className="text-sm font-semibold">المراجع المخوّل<select disabled={busy||!!baseline} required className={field} value={draft.reviewerId} onChange={e=>fieldChange({reviewerId:e.target.value})}><option value="">اختر المراجع</option>{users.filter(u=>u.stationId===draft.stationId&&departmentIdOf(u,departments)===draft.departmentId&&u.isActive!==false&&!u.deletedAt&&RbacService.hasPermission(u,'requests.manage')).map(u=><option key={u.id} value={u.id}>{u.fullName}</option>)}</select></label>
 <label className="flex items-center gap-2 text-sm"><input disabled={busy} type="checkbox" checked={draft.enabled} onChange={e=>fieldChange({enabled:e.target.checked})}/>تفعيل الفئة</label><div className="flex gap-2"><button disabled={busy} className={primary}>حفظ الفئة</button><button type="button" disabled={busy} className={button} onClick={()=>void choose(empty())}>فئة جديدة</button></div>
 {error&&<p role="alert" className="text-sm text-rose-700 sm:col-span-2">{error}</p>}
 </form></details>;
}
const subscribe=(listener:()=>void)=>dataStore.subscribe(()=>listener());
export function AdministrativeRequestWorkflowSettings({currentUser}:{currentUser:User}){
 const [snapshot,setSnapshot]=useState<{scope:string;categories:Category[]}>(),[error,setError]=useState(''),[rev,setRev]=useState(0);
 const scope=useSyncExternalStore(subscribe,()=>dataStore.foregroundScope(currentUser.id),()=>null);
 useEffect(()=>{if(!scope)return;const controller=new AbortController();setError('');void apiFetch<{categories:Category[]}>(endpoint+'/categories',{signal:controller.signal,cache:'no-store'}).then(v=>{if(!controller.signal.aborted&&dataStore.foregroundScope(currentUser.id)===scope)setSnapshot({scope,categories:v.categories});}).catch(()=>{if(!controller.signal.aborted)setError('تعذر تحميل إعداد الفئات.');});return()=>controller.abort();},[scope,currentUser.id,rev]);
 return scope&&snapshot?.scope===scope?<div className="space-y-2"><p className="text-sm text-slate-600">الطلب ← قرار المراجع (موافقة، إرجاع، رفض) ← إحالة صريحة ← متابعة المهمة الأصلية. لا إغلاق تلقائي.</p><AdministrativeRequestCategoryConfig entries={snapshot.categories} users={apiService.getUsers()} refresh={()=>{setSnapshot(undefined);setRev(n=>n+1);}}/></div>:<p role="status" className="text-sm text-slate-600">{error||'إعداد الفئات متاح عند الاتصال بالخادم.'}</p>;
}
export default function AdministrativeRequestsPanel({currentUser,onClose}:{currentUser:User;onClose:()=>void}){
 const authority=useSyncExternalStore(subscribe,()=>dataStore.foregroundScope(currentUser.id),()=>null);
 const [snapshot,setSnapshot]=useState<{authority:string;value:Result}>();
 const data=authority&&snapshot?.authority===authority?snapshot.value:undefined;
 const setData=(value:Result|undefined)=>setSnapshot(value&&authority?{authority,value}:undefined);
 const [error,setError]=useState(''),[rev,setRev]=useState(0),[cursor,setCursor]=useState('');
 const [category,setCategory]=useState(''),[details,setDetails]=useState(''),[requestId,setRequestId]=useState(()=>newId('req-admin')),[busy,setBusy]=useState(false);
 const refresh=()=>{setCursor('');setData(undefined);setRev(n=>n+1);};
 useEffect(()=>{if(!authority)return;const controller=new AbortController();setError('');setData(undefined);void apiFetch<Result>(endpoint+(cursor?'?cursor='+encodeURIComponent(cursor):''),{signal:controller.signal,cache:'no-store'}).then(result=>{if(!controller.signal.aborted&&authClient.getSession()?.user.id===currentUser.id&&dataStore.foregroundScope(currentUser.id)===authority)setData(result);}).catch(err=>{if(!controller.signal.aborted)setError(err instanceof Error?err.message:'تعذر تحميل الطلبات.');});return()=>controller.abort();},[currentUser.id,cursor,rev,authority]);
 const users=apiService.getUsers();
 const submit=async(e:React.FormEvent)=>{e.preventDefault();if(busy)return;setBusy(true);setError('');try{await apiFetch(endpoint,{method:'POST',json:{id:requestId,categoryId:category,details}});setDetails('');setRequestId(newId('req-admin'));refresh();}catch(err){setError(err instanceof Error?err.message:'تعذر إرسال الطلب.');}finally{setBusy(false);}};
 return <Modal isOpen onClose={onClose} title="الطلبات الإدارية" subtitle="مراجعة إدارية مستقلة عن التكليف والتنفيذ. التفاصيل لا تظهر في الطلبات العامة أو العمل دون اتصال." maxWidth="4xl" mobileSheet>
 <div className="space-y-4" dir="rtl">
  <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-sm text-slate-600">طلباتك الخاصة والطلبات التي كُلّفت بمراجعتها فقط.</p><button className={button} onClick={refresh}>تحديث</button></div>
  {error&&<p role="alert" className="text-sm text-rose-700">{error}</p>}
  {!data&&!error&&<p role="status" className="text-sm text-slate-600">جارٍ تحميل الطلبات…</p>}
  {data?.configuration&&<AdministrativeRequestCategoryConfig entries={data.configuration} refresh={refresh} users={users}/>}
  {!!data?.categories.length&&<details className="rounded-xl border border-blue-200 bg-white p-3"><summary className="cursor-pointer font-semibold text-blue-700">طلب إداري جديد</summary><form onSubmit={submit} className="mt-3 space-y-3"><label className="block text-sm font-semibold">الفئة والمحطة<select required className={field} value={category} onChange={e=>setCategory(e.target.value)}><option value="">اختر الفئة</option>{data.categories.map(c=><option key={c.id} value={c.id}>{c.name} · {stationName(stationsOf(apiService.getSettings()),c.stationId)}</option>)}</select></label><label className="block text-sm font-semibold">التفاصيل<textarea className={field} required rows={4} maxLength={4000} value={details} onChange={e=>setDetails(e.target.value)}/></label><button className={primary} disabled={busy}>{busy?'جارٍ الإرسال…':'إرسال للمراجعة'}</button></form></details>}
  {data&&!data.categories.length&&!data.items.length&&<p className="rounded-xl border border-slate-200 bg-slate-50 p-3 text-sm text-slate-600">لا توجد طلبات متاحة في هذه الدفعة أو فئات مفعلة لحسابك.</p>}
  {data?.items.map(item=><article key={item.id} className="space-y-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4"><div className="flex flex-wrap items-start justify-between gap-2"><div><h3 className="font-bold text-slate-900">{item.categoryName}</h3><p className="text-xs text-slate-600">{item.requesterName} · {stationName(stationsOf(apiService.getSettings()),item.stationId)}</p></div><div className="flex flex-wrap gap-2"><span className="rounded-md bg-white px-2 py-1 text-xs font-semibold text-slate-700">{states[item.review.state]}</span>{item.dispatched&&<span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-semibold text-blue-800">{item.taskStatus?'حالة المهمة: '+statusLabel(item.taskStatus,'task'):item.dispatchKind==='DEPARTMENT'?'أُحيل لقائمة القسم':'أُحيل للتنفيذ'}</span>}</div></div><details><summary className="cursor-pointer text-sm font-semibold text-blue-700">تفاصيل الطلب وسجل المراجعة</summary><p className="mt-2 whitespace-pre-wrap break-words text-sm leading-relaxed">{item.details}</p><ol className="mt-3 space-y-2 text-xs text-slate-600">{item.review.history.map((h,i)=><li key={i}>{states[h.state]} · {new Date(h.at).toLocaleString('ar')} {h.reason&&<p className="break-words">{h.reason}</p>}</li>)}</ol></details><Action key={item.version} item={item} refresh={refresh} users={users}/></article>)}
  {data?.nextCursor&&<div className="flex flex-wrap justify-end gap-2"><p className="text-xs text-slate-600 self-center">تُعرض البيانات على دفعات محدودة.</p><button className={button} onClick={()=>setCursor(data.nextCursor!)}>الدفعة التالية</button></div>}
 </div></Modal>;
}
