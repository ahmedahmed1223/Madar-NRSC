import { useState } from 'react';
import type { RosterAdjustmentSummary } from '../../shared/rosterCenter';
import type { HrScope } from '../../shared/hrLeavePolicy';
import { arabicDate } from '../../shared/dates';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { hrButton,hrField,hrLabel,hrPanel,hrPrimary,HrState,useHrRead } from '../hr/hrUi';
const endpoint='/api/v1/roster-center/adjustments';
const status={PENDING:'قيد المراجعة',APPROVED_FOR_REVIEW:'مقبول للمراجعة؛ لم يُنشر',REJECTED:'مرفوض',WITHDRAWN:'مسحوب'};
type Shift={id:string;date:string;label:string;start:string;end:string};
type Read={rows:RosterAdjustmentSummary[];eligible:Shift[];enabled:boolean;canManage:boolean};
export function AdjustmentRows({rows,stage,onChanged}:{rows:RosterAdjustmentSummary[];stage:'OWNER'|'MANAGER'|'HR'|'READ';onChanged:()=>void}) {
  const [busy,setBusy]=useState(false),[error,setError]=useState('');
  async function decide(row:RosterAdjustmentSummary,approve:boolean){
    if(busy)return;
    const action=stage==='OWNER'?'WITHDRAW':stage==='HR'?(approve?'HR_APPROVE':'HR_REJECT'):(approve?'APPROVE':'REJECT');
    if(!await confirmDialog({title:'تأكيد قرار طلب تعديل الدوام',message:'سيُسجل القرار فقط ولن تتغير المناوبة المنشورة تلقائيًا.',confirmLabel:'تأكيد',focusCancel:true}))return;
    setBusy(true);setError('');
    try{await apiFetch(endpoint+'/'+row.id,{method:'PATCH',json:{stationId:row.stationId,departmentId:row.departmentId,revision:row.revision,action}});onChanged();}
    catch(e){setError(e instanceof Error?e.message:'تعذر حفظ القرار.');onChanged();}
    finally{setBusy(false);}
  }
  return <>{error&&<p role="alert" className="text-sm text-amber-900">{error}</p>}{!rows.length?<p className="text-sm text-slate-600">لا توجد طلبات تعديل في الفترة.</p>:<ul className="divide-y divide-slate-200">{rows.map(row=><li key={row.id} className="grid gap-2 py-3 sm:grid-cols-[minmax(0,1fr)_auto]"><div><strong>{row.userName} · {arabicDate(row.date)}</strong><p className="text-sm">المنشور <bdi>{row.originalStart} – {row.originalEnd}</bdi> · المقترح <bdi>{row.start} – {row.end}</bdi></p><p className="text-xs text-slate-600">{status[row.status]}{row.nextApproval&&' · التالي: '+(row.nextApproval==='HR'?'الموارد البشرية':'مدير القسم')}</p></div>{row.status==='PENDING'&&(stage==='OWNER'||row.nextApproval===stage)&&<div className="flex flex-wrap gap-2"><button className={hrButton} type="button" disabled={busy} onClick={()=>void decide(row,false)}>{stage==='OWNER'?'سحب الطلب':'رفض'}</button>{stage!=='OWNER'&&<button type="button" className={hrPrimary} disabled={busy} onClick={()=>void decide(row,true)}>قبول للمراجعة</button>}</div>}</li>)}</ul>}</>;
}
export function RosterAdjustmentPanel({userId,from,to,online,scope}:{userId:string;from:string;to:string;online:boolean;scope?:HrScope}) {
  const query=new URLSearchParams({from,to,...scope});
  const read=useHrRead<Read>(endpoint+'?'+query,JSON.stringify([userId,scope,from,to,online]),online);
  const [selection,setSelection]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState('');
  const chosen=read.data?.eligible.find(row=>row.id===selection);
  const enabled=read.data?.enabled;
  if(!online||(!read.loading&&!read.error&&!enabled&&!read.data?.rows.length))return null;
  async function send(){
    if(!chosen||!start||!end||busy)return;
    if(!await confirmDialog({title:'طلب تعديل مناوبة',message:'الطلب اقتراح للمراجعة. تبقى المناوبة المنشورة كما هي حتى قرار مستقل ونشر الجدول.',confirmLabel:'إرسال الطلب',focusCancel:true}))return;
    setBusy(true);setError('');
    try{await apiFetch(endpoint,{method:'POST',json:{shiftId:chosen.id,start,end}});setSelection('');read.refresh();}
    catch(e){setError(e instanceof Error?e.message:'تعذّر إرسال الطلب.');}
    finally{setBusy(false);}
  }
  return <section className={hrPanel+' grid gap-3'} aria-label="طلبات تعديل المناوبات"><h3 className="font-bold">طلبات تعديل المناوبات</h3><p className="text-sm text-slate-600">الموافقة على الطلب لا تغيّر المناوبة المنشورة. نشر تعديل الجدول خطوة مستقلة بيد مدير الدوام المخوّل.</p>
    <HrState {...read}>{read.data&&<>
      {!scope&&enabled&&<div className="grid gap-2 sm:grid-cols-2"><label className={hrLabel}>المناوبة المنشورة<select className={hrField} value={selection} onChange={e=>{const selected=read.data?.eligible.find(row=>row.id===e.target.value);setSelection(e.target.value);setStart(selected?.start??'');setEnd(selected?.end??'');}}><option value="">اختر مناوبة قادمة</option>{read.data.eligible.map(row=><option key={row.id} value={row.id}>{arabicDate(row.date)} · {row.label} · {row.start} – {row.end}</option>)}</select></label>{chosen&&<><label className={hrLabel}>البدء المقترح<input className={hrField} type="time" value={start} onChange={e=>setStart(e.target.value)}/></label><label className={hrLabel}>الانتهاء المقترح<input className={hrField} type="time" value={end} onChange={e=>setEnd(e.target.value)}/></label><button className={hrPrimary} type="button" disabled={busy||!start||!end||start===end} onClick={()=>void send()}>إرسال للمراجعة</button></>}</div>}
      {error&&<p role="alert" className="text-sm text-amber-900">{error}</p>}
      <AdjustmentRows rows={read.data.rows} stage={scope?'MANAGER':'OWNER'} onChanged={read.refresh}/>
    </>}</HrState>
  </section>;
}
