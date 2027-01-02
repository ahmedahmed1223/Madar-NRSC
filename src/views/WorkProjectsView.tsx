import {useEffect,useMemo,useRef,useState,useSyncExternalStore} from 'react';
import {FolderGit2,Plus,ArrowUpLeft,RefreshCw,Link2,CalendarDays,LayoutGrid,List} from 'lucide-react';
import {apiFetch,ApiError} from '../services/http';
import {authClient} from '../services/authClient';
import {dataStore} from '../services/dataStore';
import {apiService} from '../services/api';
import {ProjectActions} from '../components/tasks/ProjectActions';
import {ProjectCover,ProjectAppearanceEditor} from '../components/tasks/ProjectAppearance';
import {ProjectTaskComposer} from '../components/tasks/ProjectTaskComposer';
import {RbacService} from '../services/rbacService';
import {normalizeTaskStatus} from '../shared/taskWorkflow';
import type {ProjectColumn} from '../shared/workProjects';
import {TasksView} from './TasksView';
import {TaskTimelineView} from '../components/tasks/TaskTimelineView';
import {PROJECT_STATUS_LABELS,defaultProjectTypes,templateColumns,type ProjectDetail,type ProjectDraft,type ProjectPage,type ProjectRef,type WorkProject} from '../shared/workProjects';
import {PRODUCTION_RECORD_LABELS} from '../shared/productionRelations';
import type {ProductionCenterPage} from '../shared/productionCenter';
import type {WorkFocus} from '../shared/workFocus';
import type {EditorialTask,User} from '../types';
import {statusLabel} from '../shared/labels';
const endpoint='/api/v1/work-projects';
const subscribe=(notify:()=>void)=>dataStore.subscribe(()=>notify());
const field='min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const button='inline-flex min-h-11 items-center gap-1.5 justify-center rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50';
const primary=button+' !bg-blue-700 !text-white !border-blue-700 hover:!bg-blue-800';
const panel='min-w-0 rounded-xl border border-slate-200 bg-white p-4';
const today=()=>new Date().toISOString().slice(0,10);
type Choice=readonly [string,string];
function ProjectSelect({label,value,options,onChange,empty,required=false}:{label:string;value:string;options:readonly Choice[];onChange:(value:string)=>void;empty?:string;required?:boolean}){
 return <label className="grid min-w-0 gap-1 text-sm">{label}<select required={required} className={field} value={value} onChange={e=>onChange(e.target.value)}>{empty!==undefined&&<option value="">{empty}</option>}{options.map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>;
}
const optionsOf=(items:readonly {id:string;name:string}[]|undefined):Choice[]=>items?.map(i=>[i.id,i.name])??[];
type Mode='overview'|'board'|'list'|'timeline'|'calendar'|'links';
type Snapshot<T>={authority:string;value:T};
type PendingDraft=Snapshot<ProjectDraft>&{entry:string;projectId?:string|null;revision?:number;idempotencyKey?:string};
const denied=(e:unknown)=>e instanceof ApiError&&[401,403,404,410].includes(e.status);
const inScope=(draft:ProjectDraft,page:ProjectPage)=>page.canCreate&&
 (!draft.stationId||page.stations.some(s=>s.id===draft.stationId))&&
 (!draft.departmentId||page.departments.some(d=>d.id===draft.departmentId));
type Props={currentUser:User;projectId?:string|null;onNavigate:(path:string)=>void;onSaveTask:(task:Partial<EditorialTask>)=>Promise<boolean>};
export function WorkProjectsView({currentUser,projectId,onNavigate,onSaveTask}:Props){
 const actor=currentUser.id,authority=useSyncExternalStore(subscribe,()=>dataStore.foregroundScope(actor),()=>null);
 const entry=useSyncExternalStore(subscribe,()=>dataStore.workspaceEntryScope(actor),()=>null);
 const [page,setPageSnapshot]=useState<Snapshot<ProjectPage>>(),[detail,setDetailSnapshot]=useState<Snapshot<ProjectDetail>>(),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const [reload,setReload]=useState(0),[station,setStation]=useState(''),[department,setDepartment]=useState(''),[status,setStatus]=useState(''),[q,setQ]=useState('');
 const [search,setSearch]=useState('');
 const [trash,setTrash]=useState(false);
 const [adding,setAdding]=useState<Snapshot<ProjectColumn>&{id:string}>();
 function actionDone(openId?:string){
  setTrash(false);setReload(v=>v+1);
  if(openId||projectId)onNavigate('/work-projects'+(openId?'/'+encodeURIComponent(openId):''));
 }
 const [typeFilter,setTypeFilter]=useState('');
 const [filterOpen,setFilterOpen]=useState(false);
 const [pending,setDraft]=useState<PendingDraft>(),[mode,setMode]=useState<Mode>('overview'),[refQuery,setRefQuery]=useState(''),[choices,setChoices]=useState<{ref:ProjectRef;title:string}[]>([]);
 const [loadError,setLoadError]=useState('');
 const draft=pending&&pending.entry===entry&&pending.authority===authority&&pending.projectId===projectId?pending.value:undefined;
 const [linkKind,setLinkKind]=useState<ProjectRef['kind']>('tasks'),[choice,setChoice]=useState(''),[choiceMore,setChoiceMore]=useState('');
 const [taskVersion,setTaskVersion]=useState(0),[mutation,setMutation]=useState(false);
 const valid=()=>!!authority&&authClient.getSession()?.user.id===actor&&dataStore.foregroundScope(actor)===authority;
 const sameScope=(value:{scope:{userId:string;dbId:string}})=>valid()&&value?.scope?.userId===actor&&value.scope.dbId===dataStore.workspaceDatabase(actor);
 const current=authority&&detail?.authority===authority&&sameScope(detail.value)&&detail.value.project.id===projectId?detail.value:undefined;
 const list=authority&&page?.authority===authority&&sameScope(page.value)?page.value:undefined;
 const types=list?.types??defaultProjectTypes;
 const typeChoices=types.map(t=>[t.id,t.name+(t.enabled?'':' (مخفي)')] as const);
 const typeName=(id:string)=>types.find(t=>t.id===id)?.name??'نوع سابق';
 const setPage=(value:ProjectPage|undefined)=>setPageSnapshot(value&&authority?{authority,value}:undefined);
 const setDetail=(value:ProjectDetail|undefined)=>setDetailSnapshot(value&&authority?{authority,value}:undefined);
 const mutating=useRef(false);mutating.current=mutation;
 function clearAccess(){
  setPage(undefined);setDetail(undefined);setChoices([]);setChoice('');setChoiceMore('');setRefQuery('');setDraft(undefined);
 }
 useEffect(()=>{
  const controller=new AbortController();setPage(undefined);setDetail(undefined);setChoices([]);setChoice('');setChoiceMore('');setError('');setLoadError('');setBusy(!!authority);
  // An offline foreground has no authority. Retain only an in-memory draft for the
  // same workspace entry and revalidate the original access revision before reuse.
  setDraft(old=>old&&old.entry===entry&&old.projectId===projectId&&(!authority||old.authority===authority)&&authClient.getSession()?.user.id===actor?old:undefined);
  if(!authority||!entry)return ()=>controller.abort();
  const params=new URLSearchParams();if(station)params.set('station',station);if(department)params.set('department',department);if(status)params.set('state',status);if(typeFilter)params.set('type',typeFilter);if(q)params.set('q',q);if(trash&&!projectId)params.set('trash','1');
  let checking=false,needsList=true;
  async function load(refresh=false){
   if(checking||controller.signal.aborted||refresh&&(document.hidden||mutating.current)||!valid())return;
   checking=true;
   try{
    const init={signal:controller.signal,cache:'no-store' as const};
    if(needsList||!projectId){
     const a=await apiFetch<ProjectPage>(endpoint+'?'+params,init);
     if(controller.signal.aborted)return;
     if(!sameScope(a))throw new ApiError(403,'تغيّر نطاق المشاريع.');
     setDraft(old=>old&&inScope(old.value,a)?old:undefined);
     setPage(a);needsList=false;
    }
    if(projectId){
     const d=await apiFetch<ProjectDetail>(endpoint+'/'+encodeURIComponent(projectId),init);
     if(controller.signal.aborted)return;
     if(!sameScope(d)||d.project?.id!==projectId)throw new ApiError(403,'تغيّر نطاق المشروع.');
     if(!d.project.canManage)setDraft(undefined);
     await dataStore.loadReferences('tasks',d.tasks.map(t=>t.id));
     if(controller.signal.aborted||!sameScope(d))return;
     setDetail(d);
    }
    setLoadError('');
   }catch(e){
    if(controller.signal.aborted)return;
    needsList=true;
    if(denied(e)||!valid())clearAccess();
    else {setPage(undefined);setDetail(undefined);setChoices([]);setChoice('');setChoiceMore('');}
    setLoadError(e instanceof ApiError?e.message:'تعذّر تحميل المشاريع. حاول التحديث مجددًا.');
   }
   finally{checking=false;if(!controller.signal.aborted)setBusy(false);}
  }
  void load();
  // Active scope is checked at a bounded cadence. No local durable grant from project membership.
  const refresh=()=>void load(true),timer=window.setInterval(refresh,15000);window.addEventListener('focus',refresh);
  return ()=>{controller.abort();window.clearInterval(timer);window.removeEventListener('focus',refresh);};
 },[authority,entry,projectId,reload,station,department,status,typeFilter,q,trash]);
 useEffect(()=>{setMode('overview');setAdding(undefined);if(projectId)setTrash(false);},[projectId,authority]);
 useEffect(()=>dataStore.subscribe(e=>{if(e.type==='data-changed'&&e.collections.includes('tasks'))setTaskVersion(v=>v+1);}),[actor]);
 const tasks=useMemo(()=>{if(!current)return[];const byId=new Map(apiService.getTasks().map(t=>[t.id,t]));return current.tasks.flatMap(({id})=>{const task=byId.get(id);return task&&!(task as EditorialTask&{deletedAt?:string}).deletedAt?[task]:[];});},[current,taskVersion]);
 const userOptions=apiService.getUsers().filter(u=>u.isActive!==false&&!u.deletedAt);
 const nameOf=(u:string)=>userOptions.find(user=>user.id===u)?.fullName||'عضو';
 const start=()=>{
  if(!authority||!entry||!valid()||!list?.canCreate||projectId)return;
  const stationId=list.stations.find(s=>s.id===currentUser.stationId)?.id||list.stations[0]?.id||'';
  const type=types.find(t=>t.enabled)?.id;if(!type)return;
  setDraft({entry,authority,projectId,idempotencyKey:crypto.randomUUID(),value:{name:'',goal:'',stationId,ownerId:actor,memberIds:[],status:'PLANNED',type,startsOn:today(),endsOn:today(),columns:templateColumns(type,types)}});
 };
 const edit=(p:WorkProject)=>{
  if(!authority||!entry||!valid()||!p.canManage||p.id!==projectId)return;
  const {id,revision,canManage,createdAt,updatedAt,coverPreview,trashedAt,...value}=p;
  setDraft({entry,authority,projectId,revision,value:{...value,columns:value.columns||templateColumns(value.type)}});
 };
 const change=<K extends keyof ProjectDraft>(key:K,value:ProjectDraft[K])=>setDraft(old=>old?{...old,value:{...old.value,[key]:value}}:old);
 const canSave=!!draft&&!!list&&inScope(draft,list)&&(!projectId||current?.project.canManage===true);
 async function save(){
  if(!draft||!pending||!canSave||!valid()||mutation||busy)return;setMutation(true);setError('');
  try{
    const p=await apiFetch<WorkProject>(current?endpoint+'/'+current.project.id:endpoint,{method:current?'PATCH':'POST',json:current?{...draft,departmentId:draft.departmentId??null,revision:pending.revision}:{...draft,idempotencyKey:pending.idempotencyKey}});
    if(!valid())return;setDraft(undefined);setReload(v=>v+1);onNavigate(endpoint.replace('/api/v1','')+'/'+p.id);
  }catch(e){if(valid()){if(denied(e))clearAccess();setError(e instanceof Error?e.message:'تعذّر حفظ المشروع.');}}finally{setMutation(false);}
 }
 async function changeLink(ref:ProjectRef,remove=false){
  if(!current||!valid()||mutation)return;setMutation(true);setError('');
  try{
   const result=await apiFetch<ProjectDetail>(endpoint+'/'+current.project.id+'/links',{method:remove?'DELETE':'POST',json:{revision:current.project.revision,ref}});
   if(!sameScope(result))return;await dataStore.loadReferences('tasks',result.tasks.map(t=>t.id));if(sameScope(result)){setDetail(result);setChoice('');}
  }catch(e){if(valid())setError(e instanceof Error?e.message:'تعذّر تحديث الربط.');}finally{setMutation(false);}
 }
 async function reorderTask(taskId:string,target?:number){
  if(!current||!valid()||mutation||current.metrics.partial)return;const i=current.tasks.findIndex(t=>t.id===taskId);if(i<0||(!i&&target===undefined))return;
  const refs:ProjectRef[]=[...current.tasks.map(t=>({kind:'tasks' as const,id:t.id})),...current.links.map(l=>l.ref),...current.focusLinks.map(l=>({kind:'workFocus' as const,id:l.id}))];
  if(target===undefined)[refs[i-1],refs[i]]=[refs[i],refs[i-1]];
  else {
   const positions=current.tasks.flatMap((t,j)=>normalizeTaskStatus(t.status)===normalizeTaskStatus(current.tasks[i].status)?[j]:[]);
   if(target===positions.indexOf(i)||target<0||target>=positions.length)return;
   const group=positions.filter(j=>j!==i).map(j=>refs[j]);group.splice(target,0,refs[i]);
   positions.forEach((pos,j)=>refs[pos]=group[j]);
  }
  setMutation(true);setError('');
  try{const r=await apiFetch<ProjectDetail>(endpoint+'/'+current.project.id+'/order',{method:'PUT',json:{revision:current.project.revision,refs}});if(sameScope(r))setDetail(r);}catch(e){if(valid())setError(e instanceof Error?e.message:'تعذّر ترتيب المراجع.');}finally{setMutation(false);}
 }
 async function searchRefs(cursor?:string){
  if(!current||!valid())return;setMutation(true);setError('');
  try{
   if(linkKind==='workFocus'){
    const r=await apiFetch<{items:WorkFocus[]}>('/api/v1/work-focus',{cache:'no-store'});
    if(valid())setChoices(r.items.filter(x=>x.title.includes(refQuery)).slice(0,100).map(x=>({ref:{kind:'workFocus',id:x.id},title:x.title})));
    setChoiceMore('');
   }else{
    const params=new URLSearchParams({kind:linkKind,q:refQuery});if(cursor)params.set('cursor',cursor);
    const r=await apiFetch<ProductionCenterPage>('/api/v1/production-center?'+params,{cache:'no-store'});
    if(sameScope(r)){const rows=r.items.map(i=>({ref:i.ref,title:i.title}));setChoices(old=>cursor?[...old,...rows]:rows);setChoiceMore(r.nextCursor||'');}
   }
  }catch(e){if(valid())setError(e instanceof Error?e.message:'تعذّر البحث عن السجلات.');}
  finally{setMutation(false);}
 }
 const tabs:{id:Mode;label:string;Icon?:typeof List}[]=[{id:'overview',label:'نظرة عامة'},{id:'board',label:'اللوحة',Icon:LayoutGrid},{id:'list',label:'القائمة',Icon:List},{id:'timeline',label:'الخط الزمني'},{id:'calendar',label:'التقويم',Icon:CalendarDays},{id:'links',label:'المخرجات المرتبطة',Icon:Link2}];
 const p=current?.project;
 const canLink=!!p?.canManage&&p.status!=='ARCHIVED';
 const rows=useMemo(()=>{
  if(!current)return[];
  if(mode==='links')return [...current.links.map(l=>({ref:l.ref,path:l.path,title:PRODUCTION_RECORD_LABELS[l.ref.kind]+' · '+l.title,extra:''})),...current.focusLinks.map(l=>({ref:{kind:'workFocus' as const,id:l.id},path:l.path,title:'محدد · '+l.title,extra:''}))];
  const tasks=mode==='calendar'?current.tasks.filter(t=>t.dueDate).sort((a,b)=>a.dueDate!.localeCompare(b.dueDate!)):current.tasks;
  return tasks.map(t=>({ref:{kind:'tasks' as const,id:t.id},title:t.title,path:'/tasks/'+encodeURIComponent(t.id),extra:mode==='calendar'?t.dueDate?.slice(0,10):statusLabel(t.status,'task')}));
 },[mode,current]);
 return <div dir="rtl" className="space-y-2 sm:space-y-3">
  <header className="flex flex-wrap items-center justify-between gap-2"><div className="min-w-0">
   <h1 className="text-xl font-bold text-slate-900 inline-flex items-center gap-2"><FolderGit2 size={21}/>{p?.name||(trash?'سلة المشاريع':'المشاريع')}</h1>
  </div><div className="flex flex-wrap gap-2">{p&&<button className={button} onClick={()=>onNavigate('/work-projects')}>كل المشاريع</button>}
  <button className={button} onClick={()=>setReload(v=>v+1)} disabled={busy||mutation}><RefreshCw size={15}/>تحديث</button>
  {!draft&&!projectId&&list?.canCreate&&<button type="button" className={button} onClick={()=>setTrash(v=>!v)}>{trash?'كل المشاريع':'سلة المشاريع'}</button>}
  {!draft&&p?.canManage&&<ProjectActions project={p} trashed={false} onDone={actionDone}/>}
  {!draft&&!trash&&!projectId&&list?.canCreate&&<button className={primary} onClick={start}><Plus size={16}/>مشروع جديد</button>}
  {!draft&&p?.canManage&&<button className={button} onClick={()=>edit(p)}>إعدادات المشروع</button>}</div></header>
  {(loadError||error)&&<p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{loadError||error}</p>}
  {pending&&(!authority||loadError)&&<p role="status">المسودة غير محفوظة. أبقِ الصفحة مفتوحة حتى نتحقق من صلاحية الوصول مجددًا.</p>}
  {busy&&<p role="status">جارٍ تحميل المشاريع…</p>}
  {draft&&list&&(projectId?current?.project.canManage:list.canCreate)&&<form className={panel+' space-y-3'} onSubmit={e=>{e.preventDefault();void save();}}>
   <h2 className="text-base font-bold">{p?'إعدادات المشروع':'إنشاء مشروع'}</h2>
   <div className="grid gap-3 sm:grid-cols-2">
   <label className="grid gap-1 text-sm">الاسم<input required maxLength={120} className={field} value={draft.name} onChange={e=>change('name',e.target.value)}/></label>
   <ProjectSelect label="نوع المشروع" value={draft.type} options={typeChoices.filter(([id],i)=>types[i].enabled||id===draft.type)} onChange={type=>{change('type',type as ProjectDraft['type']);change('columns',templateColumns(type,types));}}/>
   <label className="grid gap-1 text-sm sm:col-span-2">الهدف<textarea maxLength={2000} className={field+' min-h-20 py-2'} value={draft.goal} onChange={e=>change('goal',e.target.value)}/></label>
   <ProjectSelect label="المحطة" required value={draft.stationId} options={optionsOf(list?.stations)} onChange={v=>{change('stationId',v);change('departmentId',undefined);change('memberIds',[]);change('ownerId',actor);if(draft.appearance?.coverId)change('appearance',{...draft.appearance,coverId:null});}}/>
   <ProjectSelect label="القسم" empty="كل أقسام المحطة" value={draft.departmentId||''} options={optionsOf(list?.departments)} onChange={v=>change('departmentId',v||undefined)}/>
   <ProjectSelect label="المسؤول" value={draft.ownerId} options={userOptions.filter(u=>u.id===actor||u.stationId===draft.stationId).map(u=>[u.id,u.fullName])} onChange={v=>change('ownerId',v)}/>
   <ProjectSelect label="الحالة" value={draft.status} options={Object.entries(PROJECT_STATUS_LABELS)} onChange={v=>change('status',v as ProjectDraft['status'])}/>
   <label className="grid gap-1 text-sm">يبدأ في<input required type="date" className={field} value={draft.startsOn} onChange={e=>change('startsOn',e.target.value)}/></label>
   <label className="grid gap-1 text-sm">ينتهي في<input required type="date" min={draft.startsOn} className={field} value={draft.endsOn} onChange={e=>change('endsOn',e.target.value)}/></label>
   </div>
   <fieldset className="border-t border-slate-200 pt-2"><legend className="text-sm font-semibold">أعضاء الفريق</legend><div className="grid gap-2 max-h-44 overflow-y-auto sm:grid-cols-2">{userOptions.filter(u=>u.stationId===draft.stationId&&u.id!==draft.ownerId).map(u=><label className="flex gap-2 items-center min-h-10 text-sm" key={u.id}><input type="checkbox" checked={draft.memberIds.includes(u.id)} onChange={e=>change('memberIds',e.target.checked?[...draft.memberIds,u.id]:draft.memberIds.filter(id=>id!==u.id))}/>{u.fullName}</label>)}</div></fieldset>
   <ProjectAppearanceEditor draft={draft} onChange={appearance=>change('appearance',appearance)}/>
   <fieldset className="border-t border-slate-200 pt-2"><legend className="font-semibold text-sm">مسميات وترتيب أعمدة اللوحة</legend><p className="text-xs text-slate-600">هذه المسميات للعرض فقط؛ قواعد الاعتماد والتسليم في المهمة الأصلية تبقى كما هي.</p>
   <div className="grid gap-2 sm:grid-cols-2">{draft.columns?.map((column,i,all)=><label key={column.status} className="text-xs text-slate-600">{statusLabel(column.status,'task')}<div className="flex gap-1"><input className={field} maxLength={40} required value={column.label} onChange={e=>change('columns',all.map(c=>c.status===column.status?{...c,label:e.target.value}:c))}/><button type="button" aria-label="تقديم العمود" disabled={!i} className={button} onClick={()=>change('columns',all.map((c,j)=>j===i?all[i-1]:j===i-1?column:c))}>↑</button></div></label>)}</div></fieldset>
   <div className="flex gap-2"><button className={primary} disabled={mutation||busy||!canSave} type="submit">حفظ</button><button type="button" className={button} onClick={()=>setDraft(undefined)}>إلغاء</button></div>
  </form>}
  {!projectId&&list&&!draft&&<>
   <div className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-white p-2 text-sm lg:grid-cols-[1.55fr_repeat(4,minmax(0,1fr))]">
   <form className="flex min-w-0 items-end gap-1" onSubmit={e=>{e.preventDefault();setQ(search.trim());}}>
     <label className="grid min-w-0 flex-1 gap-1">البحث<input type="search" className={field} value={search} onChange={e=>setSearch(e.target.value)}/></label>
     <button type="submit" className={button} disabled={busy}>بحث</button>
     <button type="button" aria-expanded={filterOpen} aria-controls="project-scope" className={button+' lg:hidden'} onClick={()=>setFilterOpen(v=>!v)}>الفلاتر</button>
   </form>
   <div id="project-scope" className={(filterOpen?'grid':'hidden')+' grid-cols-1 gap-2 sm:grid-cols-3 lg:contents'}>
   <ProjectSelect label="المحطة" empty="كل المحطات المتاحة" value={station} options={optionsOf(list.stations)} onChange={setStation}/>
   <ProjectSelect label="القسم" empty="كل الأقسام المتاحة" value={department} options={optionsOf(list.departments)} onChange={setDepartment}/>
   <ProjectSelect label="نوع المشروع" empty="كل الأنواع" value={typeFilter} options={typeChoices} onChange={setTypeFilter}/>
   <ProjectSelect label="الحالة" empty="كل الحالات" value={status} options={Object.entries(PROJECT_STATUS_LABELS)} onChange={setStatus}/></div>
   {!filterOpen&&(station||department||status||typeFilter)&&<p className="wrap-anywhere text-xs text-slate-700 lg:hidden">
    {[typeFilter&&typeName(typeFilter),list.stations.find(s=>s.id===station)?.name,list.departments.find(d=>d.id===department)?.name,Object.entries(PROJECT_STATUS_LABELS).find(([key])=>key===status)?.[1]].filter(Boolean).join(' · ')}
   </p>}</div>
   {search.trim()!==q&&<p className="text-xs text-amber-800">اضغط «بحث» لتطبيق النص الجديد.</p>}
   {!busy&&<>
   <p className="text-sm text-slate-600 wrap-anywhere">{list.items.length} مشروع متاح{q&&' · البحث المطبّق «'+q+'»'}{!list.complete?' · النتائج جزئية، ضيّق المرشحات':''}</p>
   <div className="grid grid-cols-4 gap-1 sm:gap-2">{(['PLANNED','ACTIVE','COMPLETED','ARCHIVED'] as const).map(state=><div key={state} className="min-w-0 rounded-lg border border-slate-200 bg-white p-2"><p className="text-xs text-slate-600">{PROJECT_STATUS_LABELS[state]}</p><p className="text-xl font-bold font-mono">{list.items.filter(p=>p.status===state).length}</p></div>)}</div>

   {!!list.items.length&&<div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">{list.items.map(item=><article key={item.id} className={panel+' relative hover:border-slate-400'}>
    <ProjectCover project={item} compact/>
    {item.canManage&&<div className="absolute end-3 top-3"><ProjectActions project={item} trashed={trash} onDone={actionDone}/></div>}
    <button disabled={trash} className="grid w-full gap-2 pt-2 text-start wrap-anywhere" onClick={()=>onNavigate('/work-projects/'+item.id)}>
    <div className="flex items-center justify-between gap-2 text-xs text-slate-600 min-h-8 pe-10"><span>{typeName(item.type)}</span><span>{PROJECT_STATUS_LABELS[item.status]}</span></div>
    <h2 className="font-bold text-slate-900">{item.name}</h2><p className="text-sm text-slate-600 line-clamp-2">{item.goal||'لم يحدد هدف'}</p><p className="text-xs text-slate-500">{list.stations.find(s=>s.id===item.stationId)?.name||'محطة'} · {item.startsOn} إلى {item.endsOn}</p>
   </button></article>)}</div>}{!list.items.length&&<p className={panel+' text-sm'}>{trash?'لا توجد مشاريع في السلة ضمن هذا النطاق.':'لا مشاريع تطابق النطاق الحالي.'}</p>}
   </>}
  </>}
  {current&&p&&!draft&&<>
   <ProjectCover project={p}/>
   {adding&&adding.id===p.id&&adding.authority===authority&&canLink&&<ProjectTaskComposer project={p} column={adding.value} members={userOptions.filter(u=>(u.stationId===p.stationId||u.id===actor)&&(p.ownerId===u.id||p.memberIds.includes(u.id)))} onClose={()=>setAdding(undefined)} onCreated={result=>{
    if(!sameScope(result)||result.project.id!==p.id)return;
    setAdding(undefined);setDetail(result);
    void dataStore.loadReferences('tasks',result.tasks.map(t=>t.id)).catch(()=>{if(valid())setError('حُفظت المهمة. حدّث المشروع لعرضها.');});
   }}/>}
   <nav role="group" aria-label="تبويبات المشروع" className="flex flex-wrap gap-1">{tabs.map(t=><button key={t.id} className={mode===t.id?primary:button} aria-pressed={mode===t.id} onClick={()=>setMode(t.id)}>{t.Icon&&<t.Icon size={15}/>} {t.label}</button>)}</nav>
   {mode==='overview'&&<><div className={panel+' space-y-2'}><div className="flex flex-wrap gap-4 text-sm"><strong>{PROJECT_STATUS_LABELS[p.status]}</strong><span>{typeName(p.type)}</span><span>{p.startsOn} – {p.endsOn}</span></div><p className="whitespace-pre-wrap">{p.goal||'لم يوضع هدف بعد.'}</p><p className="text-sm">المسؤول: {nameOf(p.ownerId)} · الفريق: {p.memberIds.map(nameOf).join('، ')||'—'}</p></div>
   <dl className="grid grid-cols-3 gap-2">{[['المهام المتاحة',current.metrics.visible],['مكتملة',current.metrics.completed],['متأخرة',current.metrics.overdue]].map(([k,v])=><div key={k} className={panel}><dt className="text-xs text-slate-600">{k}</dt><dd className="mt-1 text-xl font-bold font-mono">{v}</dd></div>)}</dl>
   {current.metrics.partial&&<p role="status" className="text-sm text-slate-600">التقرير جزئي: لا يعرض مراجع لم تعد متاحة بصلاحياتك الحالية.</p>}</>}
   {(mode==='board'||mode==='timeline')&&current.tasks.length!==tasks.length&&<p role="status" className="text-sm text-slate-600">بعض المهام ليست جاهزة للعرض. حدّث المشروع للتحقق.</p>}
   {mode==='board'&&<TasksView key={p.id} tasks={tasks} currentUser={currentUser} projectBoard={{columns:p.columns||templateColumns(p.type),archived:p.status==='ARCHIVED',
     onAdd:canLink&&authority&&RbacService.canOpenScreen(currentUser,'tasks')&&RbacService.hasPermission(currentUser,'tasks.view')&&RbacService.hasPermission(currentUser,'tasks.create_assign')?column=>setAdding({authority,id:p.id,value:column}):undefined,
     onProjectReorder:canLink&&!mutation&&!current.metrics.partial&&current.tasks.length===tasks.length?reorderTask:undefined}} onSaveTask={async task=>{const ok=await onSaveTask(task);if(ok)setReload(v=>v+1);return ok;}} onDeleteTask={async()=>false} onOpenLink={onNavigate}/>}
   {mode==='timeline'&&<TaskTimelineView filteredTasks={tasks} now={Date.now()} defaultTimezone={apiService.getSettings().defaultTimezone} sort="FOLLOW_UP" assigneeOf={t=>nameOf(t.assigneeId||t.assignedToId||'')} categoryBadge={()=>null} movementControl={()=>null} onSelectTask={id=>onNavigate('/tasks/'+id)}/>}
   {(['list','calendar','links'] as const).some(m=>m===mode)&&<div className={panel+' divide-y divide-slate-100'}>
    {mode==='calendar'&&<h2 className="font-bold pb-2">مواعيد تسليم المشروع</h2>}
    {rows.map((r,i)=><div key={r.ref.kind+':'+r.ref.id} className="flex flex-wrap items-center gap-2 py-3">
     <button className="min-w-0 flex-1 text-start font-semibold text-sm text-blue-700" onClick={()=>onNavigate(r.path)}>{r.title} <ArrowUpLeft size={14} className="inline"/></button>
     <span className="text-sm">{r.extra}</span>
     {canLink&&mode!=='calendar'&&<>{mode==='list'&&<button className={button} disabled={!i||current.metrics.partial||mutation} aria-label={'تقديم '+r.title} onClick={()=>void reorderTask(r.ref.id)}>↑</button>}<button className={button} onClick={()=>void changeLink(r.ref,true)}>فصل الربط</button></>}
    </div>)}{!rows.length&&<p className="text-sm text-slate-600">لا سجلات متاحة في هذا العرض.</p>}
   </div>}
   {canLink&&<section className={panel+' space-y-2'}><h2 className="font-semibold">ربط سجل موجود بالمشروع</h2><p className="text-xs text-slate-600">ينشئ ارتباطًا فقط؛ السجل الأصلي وصلاحياته وإنجازاته لا تتغير.</p>
   <div className="grid gap-2 sm:grid-cols-3"><select aria-label="نوع السجل" className={field} value={linkKind} onChange={e=>{setLinkKind(e.target.value as ProjectRef['kind']);setChoices([]);setChoiceMore('');setChoice('');}}>{(['tasks','requests','news','bulletins','episodes','productionCards','media','workFocus'] as const).map(k=><option key={k} value={k}>{k==='workFocus'?'محدد العمل':PRODUCTION_RECORD_LABELS[k]}</option>)}</select><input aria-label="بحث السجل" className={field} value={refQuery} onChange={e=>setRefQuery(e.target.value)}/><button disabled={mutation} className={button} onClick={()=>void searchRefs()}>بحث</button></div>
   {choices.length>0&&<div className="flex flex-wrap gap-2"><select aria-label="السجل المتاح" className={field+' flex-1'} value={choice} onChange={e=>setChoice(e.target.value)}><option value="">اختر السجل</option>{choices.map(c=><option value={c.ref.id} key={c.ref.id}>{c.title}</option>)}</select><button className={primary} disabled={!choice||mutation} onClick={()=>{const c=choices.find(c=>c.ref.id===choice);if(c)void changeLink(c.ref);}}>ربط</button></div>}
   {choiceMore&&<button className={button} disabled={mutation} onClick={()=>void searchRefs(choiceMore)}>عرض المزيد</button>}</section>}
  </>}
 </div>;
}
