import { HrAttachmentPanel } from './HrAttachmentPanel';
import { AdjustmentRows } from '../roster/RosterAdjustmentPanel';
import type { RosterAdjustmentSummary } from '../../shared/rosterCenter';
import { apiService } from '../../services/api';
import { RbacService } from '../../services/rbacService';
import { navigateTo } from '../../services/uiEvents';
import type { RosterSwapRequest } from '../../shared/rosterCenter';
import { useState } from 'react';
import { ClipboardCheck, CalendarClock } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { arabicDate } from '../../shared/dates';
import { leaveStatuses } from '../../shared/rosterLeaves';
import type { hrLeaveSummary } from '../../shared/hrLeaveSummary';
import type { HrScope } from '../../shared/hrLeavePolicy';
import { fmtHr, hrButton, hrPanel, hrPrimary, hrScopeQuery, hrUnit, HrEmpty, HrState, useHrRead } from './hrUi';
import { ChangingCount } from '../common/ChangingCount';

type Row=ReturnType<typeof hrLeaveSummary>;
type SwapSummary=Pick<RosterSwapRequest,'id'|'status'|'sourceName'|'targetName'|'date'|'targetDate'|'sourceShift'|'targetShift'>;
type Inbox={rows:Row[];swaps:SwapSummary[];adjustments:RosterAdjustmentSummary[];partial:boolean;canApprove:boolean};
const swapStatuses={PENDING:'بانتظار موافقة الزميل',ACCEPTED:'بانتظار اعتماد المدير',DECLINED:'اعتذر الزميل',APPROVED:'معتمد',REJECTED:'مرفوض',WITHDRAWN:'مسحوب'};
const statusTone=(row:Row)=>row.status==='APPROVED'?'bg-emerald-50 text-emerald-800':row.status==='PENDING'||row.cancellation==='PENDING'?'bg-amber-50 text-amber-900':'bg-slate-100 text-slate-700';
function nextLabel(row:Row) {return row.nextApproval==='HR'?'الموارد البشرية':row.nextApproval==='MANAGER'?'مدير القسم':'—';}
export function HrRequestsPanel({scope,range,stamp,onChanged,canReadAttachments}: {scope:HrScope;range:{from:string;to:string};stamp:string;onChanged:()=>void;canReadAttachments:boolean}) {
  const list=useHrRead<Inbox>('/api/v1/hr/requests?'+hrScopeQuery(scope,range),stamp);
  const [selected,setSelected]=useState(''),[waiting,setWaiting]=useState(true),[busy,setBusy]=useState(false),[failure,setFailure]=useState(''),[success,setSuccess]=useState('');
  const detail=useHrRead<Row>(selected?'/api/v1/hr/requests/'+encodeURIComponent(selected)+'?'+hrScopeQuery(scope):'',stamp,!!selected);
  const rows=list.data?.rows??[];
  const visible=rows.filter(row=>!waiting||row.status==='PENDING'||row.cancellation==='PENDING');
  const swaps=(list.data?.swaps??[]).filter(row=>!waiting||['PENDING','ACCEPTED'].includes(row.status));
  const adjustments=(list.data?.adjustments??[]).filter(row=>!waiting||row.status==="PENDING");
  const pending=(list.data?.adjustments??[]).filter(row=>row.status==="PENDING").length+(list.data?.swaps??[]).filter(row=>['PENDING','ACCEPTED'].includes(row.status)).length+rows.filter(row=>row.status==='PENDING'||row.cancellation==='PENDING').length;
  const current=visible.some(row=>row.id===selected)?detail.data:undefined;
  const review=(row:Row)=>{setSelected(row.id);setFailure('');setSuccess('');};
  async function decide(accept:boolean) {
    if(!current||current.nextApproval!=='HR'||!list.data?.canApprove||busy)return;
    const cancellation=current.cancellation==='PENDING';
    const action=cancellation?(accept?'HR_APPROVE_CANCEL':'HR_REJECT_CANCEL'):(accept?'HR_APPROVE':'HR_REJECT');
    if(!await confirmDialog({title:accept?'تأكيد مراجعة الموارد البشرية':'رفض الطلب',message:current.userName+' · '+current.typeLabel+' · '+arabicDate(current.from)+(current.to!==current.from?' – '+arabicDate(current.to):'')+'، هل تؤكد القرار؟',confirmLabel:'تأكيد القرار',focusCancel:true}))return;
    setBusy(true);setFailure('');setSuccess('');
    try {
      await apiFetch('/api/v1/roster-leaves/'+encodeURIComponent(current.id),{method:'PATCH',json:{action,...(action==='HR_APPROVE'?{impactRevision:current.impactRevision}:{})}});
      setSuccess('حُفظ القرار من الخادم، دون تغيير مناوبة الموظف تلقائيًا.');
      list.refresh();detail.refresh();onChanged();
    }catch(error){setFailure(error instanceof Error?error.message:'تعذّر حفظ القرار.');detail.refresh();}
    finally{setBusy(false);}
  }
  return <HrState {...list}>
    {!list.data?null:<>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 className="text-lg font-bold text-slate-900">صندوق الطلبات <ChangingCount value={pending} className={pending>0?"ms-1 inline-flex rounded-lg bg-amber-50 px-2 text-sm text-amber-900":"ms-1 inline-flex rounded-lg bg-slate-100 px-2 text-sm text-slate-700"}/></h2>
        <button type="button" className={waiting?hrPrimary:hrButton} aria-pressed={waiting} onClick={()=>{setWaiting(!waiting);setSelected('');}}>قيد المراجعة فقط</button>
      </div>
      {list.data.partial&&<p role="status" className="rounded-lg border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">النتائج جزئية. ضيّق نطاق الفترة لمراجعتها كلها.</p>}
      {success&&<p role="status" className="rounded-lg bg-emerald-50 p-3 text-sm text-emerald-900">{success}</p>}
      <div className={!adjustments.length&&!swaps.length?"grid min-w-0 gap-3 lg:grid-cols-2":"grid min-w-0 gap-3"}>
      <section className={hrPanel+' grid gap-2'} aria-label="طلبات تعديل المناوبات"><h3 className="font-semibold">تعديل المناوبات</h3><p className="text-sm text-slate-600">المراجعة لا تُغير الجدول المنشور؛ ينفّذ المدير التعديل بعد قرار مستقل.</p><AdjustmentRows rows={adjustments} stage={list.data.canApprove?'HR':'READ'} onChanged={list.refresh}/></section>
      <section className={hrPanel+' grid gap-2'} aria-label="طلبات تبديل المناوبات"><div className="flex flex-wrap items-center justify-between gap-2"><h3 className="font-semibold">تبديل المناوبات</h3>{RbacService.canOpenScreen(apiService.getCurrentUser(),'roster')&&<button className={hrButton} type="button" onClick={()=>navigateTo.emit('/roster')}>فتح مركز الدوام</button>}</div>
        <p className="text-sm text-slate-600">تظهر الطلبات الأصلية هنا دون الملاحظات الخاصة. الموافقة من الزميل والمدير المخوّل في مركز الدوام؛ لا توجد موافقة بديلة من الموارد البشرية.</p>
        {swaps.length?<ul className="divide-y divide-slate-200">{swaps.map(row=><li className="flex flex-wrap justify-between gap-2 py-2 text-sm" key={row.id}><div><strong>{row.sourceName} ← {row.targetName}</strong><p>{arabicDate(row.date)}{row.targetDate?' · '+arabicDate(row.targetDate):''}</p></div><span>{swapStatuses[row.status]}</span></li>)}</ul>:<p className="text-sm text-slate-600">لا طلبات تبديل توافق المرشح الحالي.</p>}
      </section>
      </div>
      <h3 className="font-semibold text-slate-900">طلبات الإجازات والإلغاء</h3>
      <div className="grid min-w-0 gap-3 xl:grid-cols-[minmax(0,1fr)_minmax(19rem,0.8fr)]">
        <section className={hrPanel+' p-0 sm:p-0'} aria-label="قائمة الطلبات">
          {!visible.length?<div className="p-3"><HrEmpty title="لا توجد طلبات مطابقة" action={waiting?<button type="button" className={hrButton} onClick={()=>{setWaiting(false);setSelected('');}}>عرض كل الحالات</button>:undefined}>راجع فترة العرض أعلاه أو اختر قسمًا آخر من نطاقك.</HrEmpty></div>:<ul className="divide-y divide-slate-200">
            {visible.map(row=><li key={row.id} className={(row.id===selected?'bg-blue-50 ':'')+'p-3'}>
              <div className="flex min-w-0 flex-wrap items-start justify-between gap-2">
                <div className="min-w-0"><p className="break-words font-bold text-slate-900">{row.userName}</p><p className="break-words text-sm text-slate-700">{row.typeLabel} · {arabicDate(row.from)}{row.to!==row.from&&' – '+arabicDate(row.to)}</p></div>
                <span className={'rounded-lg px-2 py-1 text-xs font-semibold '+statusTone(row)}>{row.cancellation==='PENDING'?'طلب إلغاء قيد المراجعة':leaveStatuses[row.status]}</span>
              </div>
              <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><span className="text-xs text-slate-600">المرحلة التالية: {nextLabel(row)}</span><button type="button" aria-pressed={row.id===selected} className={hrButton} onClick={()=>review(row)}>مراجعة الطلب</button></div>
            </li>)}
          </ul>}
        </section>
        <section className={hrPanel+' self-start'} aria-label="تفاصيل الطلب">
          <h3 className="mb-3 flex items-center gap-2 font-bold text-slate-900"><ClipboardCheck size={18} aria-hidden/>معاينة القرار</h3>
          {!selected?<p className="text-sm text-slate-600">اختر طلبًا للاطلاع على أثره في تغطية الوردية والرصيد قبل اتخاذ القرار. لا تعرض هذه الشاشة الملاحظات الخاصة.</p>:
            <HrState {...detail}>
              {current&&<div className="grid min-w-0 gap-3">
                <p className="break-words font-semibold">{current.userName} · {current.typeLabel}</p>
                <dl className="grid gap-1 text-sm"><div className="flex justify-between gap-2"><dt>المرحلة</dt><dd className="font-semibold">{nextLabel(current)}</dd></div><div className="flex justify-between gap-2"><dt>الكمية المحجوزة على القرار</dt><dd>{current.amount==null?'غير مهيأة':fmtHr(current.amount)+' '+hrUnit(current.unit)}</dd></div></dl>
                <div className="border-y border-slate-200 py-3"><h4 className="mb-2 flex items-center gap-2 text-sm font-semibold"><CalendarClock size={16} aria-hidden/>أثر المناوبات</h4>
                  {current.coverage?.length?<ul className="grid gap-2 text-sm">{current.coverage.map(shift=><li key={shift.id} className="rounded-lg border border-slate-200 p-2"><p className="font-semibold">{shift.label} · {arabicDate(shift.date)} <bdi dir="ltr">{shift.start}–{shift.end}</bdi></p><p className="text-slate-600">قبل: {fmtHr(shift.beforeCoverage)} · بعد: {fmtHr(shift.remainingCoverage)} · الحد: {fmtHr(shift.minimumCoverage)}</p></li>)}</ul>:<p className="text-sm text-slate-600">{current.impactRevision?'لا توجد مناوبة متأثرة ضمن النطاق الحالي.':'لا تتوفر معاينة للتغطية لهذه الحالة.'}</p>}</div>
                {canReadAttachments&&<HrAttachmentPanel key={current.id} requestId={current.id} stamp={stamp}/>}
                {failure&&<p role="alert" className="rounded-lg border border-amber-200 p-2 text-sm text-amber-900">{failure}</p>}
                {current.nextApproval==='HR'&&list.data?.canApprove?<div className="flex flex-wrap gap-2"><button type="button" className={hrPrimary} disabled={busy||current.cancellation!=='PENDING'&&!current.impactRevision} onClick={()=>void decide(true)}>اعتماد الموارد البشرية</button><button type="button" className={hrButton} disabled={busy} onClick={()=>void decide(false)}>رفض الطلب</button></div>:<p className="text-sm text-slate-600">لا يوجد قرار موارد بشرية متاح لهذه الحالة.</p>}
              </div>}
            </HrState>}
        </section>
      </div>
    </>}
  </HrState>;
}
