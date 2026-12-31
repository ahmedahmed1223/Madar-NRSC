import { useEffect,useState,useSyncExternalStore } from 'react';
import type { HrPersonalBalance,HrLeavePreview } from '../../shared/hrLeavePolicy';
import type { LeavePeriod } from '../../shared/rosterLeaves';
import { leavePeriodError } from '../../shared/rosterLeaves';
import { apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { fmtHr,hrUnit,useHrRead } from '../hr/hrUi';
import { arabicDate } from '../../shared/dates';

const subscribe=(notify:()=>void)=>dataStore.subscribe(()=>notify());
const endpoint='/api/v1/roster-leaves/balance';
const messages:Record<HrLeavePreview['status'],string>={
  NO_POLICY:'لا توجد سياسة رصيد مهيأة؛ الطلب وفق آلية الإجازات السابقة.',
  NO_ACTIVE_POLICY:'لا توجد سياسة سارية في هذا التاريخ.',
  INVALID_PERIOD:'هذه المدة أو الوحدة لا تطابق السياسة أو الوردية المنشورة.',
  OVERLAP:'تتداخل المدة مع طلب قائم؛ لم تُحسب مرتين في التوقع.',
  NOT_DEDUCTED:'لا خصم على هذا الطلب وفق السياسة.',
  UNKNOWN_BALANCE:'الخصم محسوب لكن الرصيد غير مهيأ.',
  INSUFFICIENT:'الرصيد الحالي غير كافٍ؛ التحقق النهائي عند الاعتماد.',
  NEGATIVE_ALLOWED:'يؤدي الطلب إلى رصيد سالب؛ تسمح السياسة بذلك.',
  PENDING_RISK:'الرصيد الحالي يغطي الطلب، وقد لا يكفي إذا اعتمدت الطلبات المعلقة.',
  AVAILABLE:'تقدير الخصم وفق السياسة الحالية؛ ليس اعتمادًا للطلب.',
};
export function PersonalLeaveBalance({userId,date,revision,enabled,request}:{userId:string;date:string;revision:number;enabled:boolean;request?:LeavePeriod&{type:string}}){
  const scope=useSyncExternalStore(subscribe,()=>dataStore.foregroundScope(userId),()=>null);
  const stamp=JSON.stringify([scope,revision]);
  const read=useHrRead<HrPersonalBalance>(endpoint+'?'+new URLSearchParams({date}),stamp,enabled&&!!scope&&!!date);
  const key=JSON.stringify([stamp,request,enabled]);
  const [preview,setPreview]=useState<{key:string;value?:HrLeavePreview;error?:string}>();
  const from=request?.from,to=request?.to,start=request?.start,end=request?.end,type=request?.type;
  useEffect(()=>{
    if(!enabled||!scope||!from||!to||!type)return;
    const data={from,to,start,end,type};
    if(leavePeriodError(data))return;
    const controller=new AbortController();
    const timer=setTimeout(()=>{
      void apiFetch<HrLeavePreview>(endpoint+'/preview',{method:'POST',json:data,signal:controller.signal,cache:'no-store'}).then(value=>{
        if(!controller.signal.aborted)setPreview({key,value});
      }).catch(()=>{if(!controller.signal.aborted)setPreview({key,error:'تعذرت معاينة الخصم. يمكن متابعة الطلب وفق السياسة.'});});
    },220);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[key,enabled,scope,from,to,start,end,type]);
  if(!enabled||!scope)return null;
  const value=preview?.key===key?preview.value:undefined;
  return <section className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-slate-50/70 p-3" aria-label="رصيدي الشخصي">
    <h3 className="font-bold text-slate-900">رصيدي الشخصي</h3>
    {read.loading?<p role="status" className="text-sm">جارٍ تحديث الرصيد…</p>:read.error?<p role="alert" className="text-sm">{read.error} <button type="button" className="underline" onClick={read.refresh}>إعادة المحاولة</button></p>:
      read.data?.status==='ACTIVE'?<><p className="text-xs text-slate-600"><bdi>{arabicDate(read.data.periodFrom!)} – {arabicDate(read.data.periodTo!)}</bdi> · المستعمل المؤكد بعد الإلغاءات المعتمدة</p>
        <div className="grid gap-2 sm:grid-cols-2">{read.data.rows.map(row=><article key={row.typeId} className="min-w-0 rounded-lg border border-slate-200 bg-white p-3"><strong className="break-words">{row.label}</strong>
          {row.unit==='NONE'?<p className="mt-2 text-sm text-slate-600">دون خصم رصيد</p>:<><dl className="mt-2 grid grid-cols-3 gap-2 text-sm"><div><dt className="text-xs text-slate-600">المتاح</dt><dd className="font-bold tabular-nums text-blue-800">{fmtHr(row.available)}</dd></div><div><dt className="text-xs text-slate-600">المستخدم المؤكد</dt><dd className="font-semibold tabular-nums">{fmtHr(row.used)}</dd></div><div><dt className="text-xs text-slate-600">المعلّق</dt><dd className="font-semibold tabular-nums">{fmtHr(row.pending)}</dd></div></dl><p className="mt-2 text-xs text-slate-600">الوحدة: {hrUnit(row.unit)} · بعد المعلّق (توقع): {fmtHr(row.estimatedAfterPending)}</p></>}
        </article>)}</div><p className="text-xs text-slate-600">الطلبات المعلقة لا تُخصم من الرصيد المؤكد قبل الاعتماد.</p></>:<p className="text-sm text-slate-600">{read.data?.status==='NO_ACTIVE_POLICY'?'لا توجد سياسة سارية في التاريخ المختار.':'لم يُهيأ الرصيد؛ لا يُفترض أنه صفر.'}</p>}
    {request&&<div className="rounded-lg border border-blue-200 bg-white p-3 text-sm" role="status" aria-label="معاينة خصم الإجازة">
      <h4 className="font-semibold">معاينة خصم الطلب</h4>
      {leavePeriodError(request)?<p className="mt-1 text-slate-600">{leavePeriodError(request)}</p>:!value?<p className="mt-1 text-slate-600">{preview?.key===key&&preview.error?preview.error:'جارٍ الحساب…'}</p>:<>
        <p className="mt-1">{messages[value.status]}</p>
        {value.amount!==undefined&&value.unit!=='NONE'&&<p className="mt-1 text-xs text-slate-600">الخصم: {fmtHr(value.amount)} {hrUnit(value.unit)} · بعد الطلب: {fmtHr(value.afterRequest)} · بعد الطلب والمعلّق (توقع): {fmtHr(value.afterPendingAndRequest)}</p>}
      </>}
    </div>}
  </section>;
}
