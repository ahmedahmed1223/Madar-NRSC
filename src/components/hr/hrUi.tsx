import { useEffect, useState, type ReactNode } from 'react';
import { apiFetch } from '../../services/http';
import { RefreshCw } from 'lucide-react';
import type { HrScope } from '../../shared/hrLeavePolicy';

export const hrPanel='midone-panel min-w-0 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 shadow-2xs';
export const hrField='min-h-11 w-full min-w-0 rounded-xl border border-slate-300 bg-white px-2.5 sm:px-3 text-base sm:text-sm text-slate-900';
export const hrButton='inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
export const hrPrimary='inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-xl bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800 focus-visible:ring-2 focus-visible:ring-blue-500 disabled:opacity-50';
export const hrLabel='grid min-w-0 gap-1 text-sm font-semibold text-slate-700';
export const fmtHr=(value:number|null|undefined)=>value==null?'غير معروف':new Intl.NumberFormat('ar',{maximumFractionDigits:2}).format(value);
export const hrUnit=(unit:string|null|undefined)=>unit==='DAYS'?'يوم':unit==='MINUTES'?'دقيقة':unit==='NONE'?'دون رصيد':'غير مهيأ';
export const hrScopeQuery=(scope:HrScope,params:Record<string,string>={})=>new URLSearchParams({stationId:scope.stationId,departmentId:scope.departmentId,...params}).toString();
export interface HrScopeOption extends HrScope { stationName:string; departmentName:string }
export interface HrOptions { scopes:HrScopeOption[]; rights:string[] }
export interface HrEmployee extends HrScope {
  id:string; name:string; staffId?:string; jobTitle:string; skills:string[]; profileRevision:number;
  affiliations:(HrScope&{recordedAt:string;stationName?:string;departmentName?:string;kind?:"observed_before_change"|"effective_change"})[];affiliationsPartial?:boolean;
}
export interface HrCoverageRow {date:string;shiftId:string;label:string;start:string;end:string;minimum:number|null;planned:number|null;available:number|null;staffingStatus:'OPEN'|'UNKNOWN'|'MET'|'UNCONFIGURED';gap:number|null;skills:import('../../shared/rosterCenter').RosterSkillCoverage[]|null}
export interface HrReport {
  members:number;zone:string;asOf:string;partial:boolean;plannedShifts:number|null;plannedHours:number|null;actualHours:null;affectedShifts:number|null;
  leaves:{pending:number;approved:number;rejected:number;withdrawn:number;cancelled:number;cancellationPending:number};
  coverage:HrCoverageRow[];forecast:null;staffing:{openPeriods:number;unknownPeriods:number;reserveOffers:{pending:number;accepted:number};rotations:{userId:string;name:string;recordedDays:number|null;periodDays:number;shifts:number|null;hours:number|null;nights:number|null;restDays:number|null}[]};
}
type Result<T>={key:string;data?:T;error?:string};
export function useHrRead<T>(url:string,key:string,enabled=true) {
  const [revision,setRevision]=useState(0), [state,setState]=useState<Result<T>>();
  const identity=JSON.stringify([url,key,revision,enabled]);
  useEffect(()=>{
    if(!enabled||!url)return;
    const controller=new AbortController();
    void apiFetch<T>(url,{signal:controller.signal,cache:'no-store'}).then(data=>{
      if(!controller.signal.aborted)setState({key:identity,data});
    }).catch(error=>{
      if(!controller.signal.aborted)setState({key:identity,error:error instanceof Error?error.message:'تعذر الاتصال بالخادم.'});
    });
    return ()=>controller.abort();
  },[identity,url,enabled]);
  const current=enabled&&state?.key===identity?state:undefined;
  return {data:current?.data,error:current?.error,loading:enabled&&!!url&&!current,refresh:()=>setRevision(n=>n+1)};
}
export function HrEmpty({title,children,action}: {title:string;children:ReactNode;action?:ReactNode}) {
  return <div className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3 sm:p-4"><div className="min-w-0 max-w-2xl space-y-1"><p className="font-semibold text-slate-900">{title}</p><p className="text-sm leading-relaxed text-slate-600">{children}</p></div>{action}</div>;
}
export function HrState({loading,error,refresh,children}: {loading:boolean;error?:string;refresh:()=>void;children:ReactNode}) {
  if(loading)return <div role="status" className={hrPanel+' grid gap-2 sm:min-h-24'}><span className="text-sm text-slate-700">جارٍ تحميل البيانات من الخادم…</span><span aria-hidden="true" className="h-4 w-3/4 rounded-md bg-slate-100"/><span aria-hidden="true" className="h-4 w-1/2 rounded-md bg-slate-100"/></div>;
  if(error)return <div role="alert" className={hrPanel+' flex flex-wrap items-center justify-between gap-3'}><p className="break-words text-sm text-slate-700">{error}</p><button type="button" onClick={refresh} className={hrButton}><RefreshCw size={16} aria-hidden/>إعادة المحاولة</button></div>;
  return <>{children}</>;
}
