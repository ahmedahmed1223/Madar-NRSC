import {useRef,useState} from 'react';
import {Modal} from '../common/Modal';
import {apiFetch} from '../../services/http';
import {apiService} from '../../services/api';
import type {ProjectColumn,ProjectDetail,WorkProject} from '../../shared/workProjects';
import type {User} from '../../types';

type Props={project:WorkProject;column:ProjectColumn;members:User[];onClose:()=>void;onCreated:(result:ProjectDetail)=>void};
const field='min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900';
export function ProjectTaskComposer({project,column,members,onClose,onCreated}:Props){
 const [key]=useState(()=>crypto.randomUUID());
 const [error,setError]=useState(''),[sending,setSending]=useState(false);
 const title=useRef<HTMLInputElement>(null);
 const review=column.status==='COMPLETED'&&apiService.getSettings().taskWorkflow?.requireReview;
 const status=review?'IN_REVIEW':column.status;
 async function submit(form:HTMLFormElement){
  if(sending||!title.current?.value.trim())return;
  const fields=Object.fromEntries([...new FormData(form)].filter(([,v])=>v));
  setSending(true);setError('');
  try{
   const result=await apiFetch<ProjectDetail>('/api/v1/work-projects/'+encodeURIComponent(project.id)+'/tasks',{
    method:'POST',json:{...fields,revision:project.revision,idempotencyKey:key,status},
   });
   onCreated(result);
  }catch(e){setError(e instanceof Error?e.message:'تعذّر إنشاء المهمة. حاول مجددًا.');setSending(false);}
 }
 return <Modal isOpen onClose={()=>{if(!sending)onClose();}} title={'إضافة مهمة إلى '+column.label} subtitle={project.name} maxWidth="md" initialFocusRef={title}>
  <form dir="rtl" onSubmit={e=>{e.preventDefault();void submit(e.currentTarget);}}>
   <fieldset disabled={sending} className="grid min-w-0 gap-3 text-sm">
    {review&&<p className="rounded-lg bg-amber-50 p-3 text-amber-900">يتطلب الإكمال مراجعة مسبقة. ستُضاف المهمة إلى مرحلة المراجعة حتى اعتمادها.</p>}
    <label>عنوان المهمة<input ref={title} name="title" className={field} required pattern=".*\S.*" maxLength={180}/></label>
    <label>المسؤول<select className={field} name="assigneeId"><option value="">دون إسناد</option>{members.map(u=><option key={u.id} value={u.id}>{u.fullName}</option>)}</select></label>
    <div className="grid min-w-0 gap-3 sm:grid-cols-2">
     <label>الأولوية<select className={field} name="priority" defaultValue="NORMAL"><option value="LOW">منخفضة</option><option value="NORMAL">عادية</option><option value="HIGH">عالية</option><option value="URGENT">عاجلة</option></select></label>
     <label className="min-w-0">موعد التسليم<input type="date" name="dueDate" className={field}/></label>
    </div>
    {status==='BLOCKED'&&<label>سبب التعطّل<textarea name="blockedReason" maxLength={500} className={field} required={apiService.getSettings().taskWorkflow?.requireBlockedReason}/></label>}
    {(status==='IN_REVIEW'||status==='COMPLETED')&&<label>ملاحظة التسليم<textarea name="deliveryNote" maxLength={2000} className={field}/></label>}
    {error&&<p role="alert" className="text-red-700">{error}</p>}
    <div className="flex flex-wrap gap-2"><button type="submit" className="min-h-11 rounded-lg bg-blue-700 px-4 font-semibold text-white">{sending?'جارٍ الحفظ…':review?'إضافة للمراجعة':'إنشاء المهمة'}</button><button type="button" className="min-h-11 px-3" onClick={onClose}>إلغاء</button></div>
   </fieldset>
  </form>
 </Modal>;
}
