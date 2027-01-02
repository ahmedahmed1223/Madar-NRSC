import { useEffect, useState } from 'react';
import { ArrowDown, ArrowUp, Plus } from 'lucide-react';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { apiFetch, ApiError } from '../../services/http';
import { PROJECT_TYPE_LABELS, type ProjectCatalog, type ProjectTypeOption } from '../../shared/workProjects';
import { GENERAL_INPUT } from './SettingsNav';

const url='/api/v1/work-projects/settings/types';
const button='inline-flex min-h-11 min-w-11 items-center justify-center gap-1 rounded-lg border border-slate-300 px-2 text-sm hover:bg-slate-100 disabled:opacity-40';
export function ProjectTypeSettings(){
 const [saved,setSaved]=useState<ProjectCatalog>();
 const [items,setItems]=useState<ProjectTypeOption[]>([]);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[message,setMessage]=useState('');
 const [refresh,setRefresh]=useState(0);
 const dirty=!!saved&&JSON.stringify(items)!==JSON.stringify(saved.items);
 const reset=()=>{setItems(saved?.items??[]);setError('');setMessage('');};
 useSettingsFormGuard(dirty,busy,reset);
 useEffect(()=>{
  const abort=new AbortController();
  setError('');
  apiFetch<ProjectCatalog>(url,{signal:abort.signal,cache:'no-store'}).then(data=>{
   if(!abort.signal.aborted){setSaved(data);setItems(data.items);}
  }).catch(err=>{if(!abort.signal.aborted)setError(err.message);});
  return ()=>abort.abort();
 },[refresh]);
 const replace=(next:ProjectTypeOption[])=>{setItems(next);setError('');setMessage('');};
 const change=(id:string,value:Partial<ProjectTypeOption>)=>replace(items.map(item=>item.id===id?{...item,...value}:item));
 const move=(index:number,delta:number)=>{
  const copy=items.slice();copy.splice(index+delta,0,...copy.splice(index,1));replace(copy);
 };
 async function save(){
  if(!saved||busy||!dirty)return;
  setBusy(true);setError('');setMessage('');
  try {
   const result=await apiFetch<ProjectCatalog>(url,{method:'PUT',json:{items,revision:saved.revision}});
   setItems(result.items);setSaved(result);setMessage('حُفظت أنواع المشاريع.');
  } catch(err){
   if(err instanceof ApiError&&[401,403].includes(err.status)){setItems([]);setSaved(undefined);}
   setError(err instanceof Error?err.message:'تعذّر حفظ الأنواع.');
  }finally{setBusy(false);}
 }
 const active=items.find(item=>item.enabled);
 return <section aria-label="إدارة أنواع المشاريع" className="min-w-0 rounded-xl border border-slate-200 bg-white p-3 sm:p-5">
  <div className="flex flex-wrap items-center justify-between gap-2">
   <h2 className="font-bold text-slate-900">أنواع المشاريع</h2>
   {saved&&<button type="button" disabled={busy||items.length>=100} className={button} onClick={()=>{
    const id='custom-'+crypto.randomUUID();
    replace([...items,{id,name:'',template:'GENERAL',enabled:true}]);
    requestAnimationFrame(()=>document.getElementById('pt-'+id)?.focus());
   }}><Plus size={16}/>إضافة نوع</button>}
  </div>
  {error&&<p className="mt-2 text-sm text-red-700" role="alert">{error}</p>}
  {!saved?(error?<button type="button" className={button} onClick={()=>setRefresh(r=>r+1)}>إعادة المحاولة</button>:<p role="status">جارٍ تحميل الأنواع…</p>):<>
   <p className="my-3 text-sm leading-6 text-slate-600">أول نوع متاح هو الافتراضي. إخفاء النوع يمنع اختياره للمشاريع الجديدة ويُبقيه في السجلات والفلاتر.</p>
   <fieldset disabled={busy} className="min-w-0 divide-y divide-slate-200">
    {items.map((item,i)=><div key={item.id} className="grid min-w-0 items-end gap-2 py-3 sm:grid-cols-2 xl:grid-cols-[1fr_1fr_auto]">
     <label className="grid min-w-0 gap-1 text-sm"><span>اسم النوع {i+1} {active===item&&<strong className="text-teal-800">· افتراضي</strong>}</span>
      <input id={'pt-'+item.id} className={GENERAL_INPUT} value={item.name} required maxLength={60} onChange={e=>change(item.id,{name:e.target.value})}/>
     </label>
     <label className="grid min-w-0 gap-1 text-sm">قالب المراحل<select className={GENERAL_INPUT} value={item.template} onChange={e=>change(item.id,{template:e.target.value as ProjectTypeOption['template']})}>
      {Object.entries(PROJECT_TYPE_LABELS).map(([key,name])=><option key={key} value={key}>{name}</option>)}
     </select></label>
     <div className="flex flex-wrap items-center gap-1 sm:col-span-2 xl:col-span-1">
      <label className="me-auto inline-flex min-h-11 items-center gap-2 px-2 text-sm"><input type="checkbox" checked={item.enabled} onChange={e=>change(item.id,{enabled:e.target.checked})}/>{item.enabled?'متاح':'مخفي'}</label>
      <button type="button" className={button} aria-label={'تقديم '+item.name} onClick={()=>move(i,-1)} disabled={!i}><ArrowUp size={16}/></button>
      <button type="button" className={button} aria-label={'تأخير '+item.name} onClick={()=>move(i,1)} disabled={i===items.length-1}><ArrowDown size={16}/></button>
      {!saved.items.some(old=>old.id===item.id)&&<button type="button" className={button} onClick={()=>replace(items.filter(x=>x!==item))}>إزالة</button>}
     </div>
    </div>)}
   </fieldset>
   <div className="flex flex-wrap items-center gap-2 border-t border-slate-200 pt-3">
    <button type="button" className="min-h-11 rounded-lg bg-teal-800 px-4 text-sm font-bold text-white disabled:opacity-50" disabled={!dirty||busy||!active||items.some(i=>!i.name.trim())} onClick={()=>void save()}>{busy?'جارٍ الحفظ…':'حفظ أنواع المشاريع'}</button>
    <button type="button" className={button} disabled={!dirty||busy} onClick={reset}>تراجع</button>
    <span role="status" className="text-sm">{active?message:'اترك نوعًا متاحًا على الأقل.'}</span>
    {error&&<button type="button" className={button} disabled={busy} onClick={()=>{setSaved(undefined);setItems([]);setRefresh(r=>r+1);}}>تجاهل تعديلاتي وتحديث القائمة</button>}
   </div>
  </>}
 </section>;
}
