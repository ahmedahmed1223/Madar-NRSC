import { PersonalLeaveBalance } from './PersonalLeaveBalance';
import { HrAttachmentPanel } from '../hr/HrAttachmentPanel';
import { GregorianDateField } from '../common/GregorianDateReadback';
import { useEffect, useState, useRef } from 'react';
import type { PersonalRosterShift } from '../../shared/personalRosterCache';
import { confirmUnsavedDiscard, useUnsavedChangesGuard } from '../../hooks/useUnsavedChangesGuard';
import { fetchMyRoster } from '../../services/personalRosterCache';
import { addDaysIso } from '../../shared/dates';
import { leaveOverlapsShift, type LeaveOffer, type LeavePeriod } from '../../shared/rosterLeaves';
import { CoverageImpact, CoverInbox, coverageGap, type OfferAction } from './RosterCoverage';
import { CalendarDays, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { arabicDate } from '../../shared/dates';
import { nextHrApproval } from '../../shared/hrLeavePolicy';
import { leavePeriodError, leaveStatuses, leaveTypes, type ApprovedLeave, type LeaveRequest, type LeaveStatus, type LeaveType } from '../../shared/rosterLeaves';

const endpoint = '/api/v1/roster-leaves';
const control = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40';
const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-40';

export function useRosterLeaves(userId: string, from: string, to: string, departmentId?: string, enabled = true) {
  const scope = JSON.stringify([userId, from, to, departmentId, enabled]);
  const [response, setResponse] = useState<{ key: string; rows: LeaveRequest[]; offers?: LeaveOffer[]; leaveOptions?: {id:string;label:string;unit?:string}[]; error?: string }>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ from, to, ...(departmentId ? { departmentId } : {}) });
    void apiFetch<{ rows: LeaveRequest[]; offers?: LeaveOffer[]; leaveOptions?: {id:string;label:string;unit?:string}[] }>(endpoint + '?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setResponse({ key: scope, rows: result.rows, offers: result.offers, leaveOptions:result.leaveOptions }); })
      .catch(error => { if (!controller.signal.aborted) setResponse({ key: scope, rows: [], error: error instanceof Error ? error.message : 'تعذّر تحميل الإجازات.' }); });
    return () => controller.abort();
  }, [scope, revision, from, to, departmentId, enabled]);
  useEffect(() => {
    if (!enabled) return;
    const focus = () => setRevision(n => n + 1);
    window.addEventListener('focus', focus);
    return () => window.removeEventListener('focus', focus);
  }, [enabled]);
  const current = enabled && response?.key === scope ? response : undefined;
  return { userId, scope, from, to, offers: current?.offers ?? [], rows: current?.rows ?? [], leaveOptions:current?.leaveOptions, error: current?.error, loading: enabled && !current, refresh, enabled, revision };
}
export function useRosterAvailability(userId: string, from: string, to: string, enabled: boolean) {
  const scope = JSON.stringify([userId,from,to,enabled]);
  const [data,setData] = useState<{ key:string; rows:ApprovedLeave[]; userIds:string[] }>();
  const [failure,setFailure] = useState('');
  const [revision,setRevision] = useState(0);
  const refresh = () => setRevision(n=>n+1);
  useEffect(()=>{
    if (!enabled) return;
    const controller = new AbortController();
    void apiFetch<{ rows:ApprovedLeave[]; userIds:string[] }>(endpoint + '/availability?' + new URLSearchParams({from,to}), {signal:controller.signal})
      .then(result=>{if(!controller.signal.aborted){setFailure('');setData({key:scope,...result});}})
      .catch(()=>{if(!controller.signal.aborted){setFailure(scope);setData(undefined);}});
    return ()=>controller.abort();
  },[scope,revision,enabled,from,to]);
  useEffect(()=>{if(!enabled)return; window.addEventListener('focus',refresh); const t=window.setInterval(refresh,60000); return ()=>{window.removeEventListener('focus',refresh); window.clearInterval(t);};},[enabled]);
  const current = enabled && data?.key === scope ? data : undefined;
  return {rows:current?.rows??[], userIds:current?.userIds??[], verified:!!current, loading:enabled && !current && failure!==scope, refresh};
}
export type RosterLeaveQuery = ReturnType<typeof useRosterLeaves>;

export function LeaveBadge() {
  return <span className="inline-flex min-w-0 items-center gap-1 rounded-md border border-violet-200 bg-violet-50 px-2 py-0.5 text-xs font-semibold text-violet-900">
    <CalendarDays size={13} aria-hidden="true" /> إجازة معتمدة
  </span>;
}

function formatPeriod(row: LeaveRequest) {
  return <><time dateTime={row.from}>{arabicDate(row.from)}</time>{row.to !== row.from && <> – <time dateTime={row.to}>{arabicDate(row.to)}</time></>}
    {row.start && row.end && <> · <bdi dir="ltr">{row.start} – {row.end}</bdi></>}</>;
}

const actions = { APPROVE:'اعتماد', REJECT:'رفض', WITHDRAW:'سحب الطلب', REQUEST_CANCEL:'طلب إلغاء الإجازة',
  APPROVE_CANCEL:'الموافقة على الإلغاء', REJECT_CANCEL:'رفض الإلغاء' } as const;
type DecisionAction = keyof typeof actions;
const waiting = (row:LeaveRequest) => row.status === 'PENDING' || row.cancellation?.status === 'PENDING';
const available = (row: LeaveRequest, manager: boolean, today:string):DecisionAction[] => {
  if (row.status === 'PENDING') return manager ? (!row.hrPolicy||nextHrApproval(row.hrPolicy.approval,row.hrApprovals)==='MANAGER'?['APPROVE','REJECT']:[]) : ['WITHDRAW'];
  if (row.status !== 'APPROVED') return [];
  if (row.cancellation?.status === 'PENDING') return manager ? (!row.hrPolicy||nextHrApproval(row.hrPolicy.approval,row.cancellation.hrApprovals)==='MANAGER'?['APPROVE_CANCEL','REJECT_CANCEL']:[]) : [];
  return !manager && row.to >= today ? ['REQUEST_CANCEL'] : [];
};

function ImpactPreview({period, userId}:{period:LeavePeriod;userId:string}) {
  const {from,to,start,end} = period;
  const invalid = leavePeriodError(period);
  const key = JSON.stringify([userId,from,to,start,end]);
  const [result,setResult] = useState<{key:string;shifts?:PersonalRosterShift[]}>();
  useEffect(()=>{
    if (invalid) return;
    const controller = new AbortController();
    const timer = setTimeout(()=>{
      const previous = addDaysIso(from,-1);
      const ranges = to > addDaysIso(previous,30) ? [{from:previous,to:previous},{from,to}] : [{from:previous,to}];
      void Promise.all(ranges.map(range=>fetchMyRoster(range,userId,controller.signal))).then(parts=>{
        if(!controller.signal.aborted) setResult({key,shifts:parts.flatMap(part=>part.shifts).filter(s=>leaveOverlapsShift(
          {from,to,start,end},{date:s.date,shift:'MORNING',startTime:s.start,endTime:s.end}))});
      }).catch(()=>{if(!controller.signal.aborted)setResult({key});});
    },220);
    return ()=>{clearTimeout(timer);controller.abort();};
  },[key,userId,invalid,from,to,start,end]);
  return <div role="status" className="grid gap-1 border-s-2 border-blue-600 ps-3 text-sm">
    {invalid || (result?.key!==key ? 'جارٍ مطابقة الوردية…' : !result.shifts ? 'تعذّر التحقق من الورديات المتأثرة.' :
      result.shifts.length ? <><strong>الورديات المتأثرة ({result.shifts.length})</strong>{result.shifts.map(s=>
        <p key={s.id}>{s.label} · {arabicDate(s.date)} · <bdi dir="ltr" className="whitespace-nowrap">{s.start} – {s.end}</bdi></p>)}</> : 'لا تتداخل الفترة مع وردية مجدولة.')}
  </div>;
}

export function RosterLeavePanel({ query, manager = false, today, onChanged, zone, requested, onShowDate, onPrepareCover }: {
  query: RosterLeaveQuery; manager?: boolean; today: string; onChanged?: () => void; zone:string;
  requested?: {shift:PersonalRosterShift}; onShowDate?:(day:string)=>void; onPrepareCover?:(offer:LeaveOffer)=>void;
}) {
  const [filter, setFilter] = useState<LeaveStatus | 'ALL'>('ALL');
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [partial, setPartial] = useState(false);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('12:00');
  const [type, setType] = useState<LeaveType>('ANNUAL');
  const optionKey=JSON.stringify([query.scope,from,adding,query.enabled]);
  const [dateOptions,setDateOptions]=useState<{key:string;options:{id:string;label:string;unit?:string}[];error?:string}>();
  useEffect(()=>{
    if(manager||!adding||!query.enabled||!from)return;
    const controller=new AbortController();
    void apiFetch<{options:{id:string;label:string;unit?:string}[]}>(endpoint+'/options?'+new URLSearchParams({date:from}),{signal:controller.signal,cache:'no-store'})
      .then(result=>{if(!controller.signal.aborted)setDateOptions({key:optionKey,options:result.options});})
      .catch(error=>{if(!controller.signal.aborted)setDateOptions({key:optionKey,options:[],error:error instanceof Error?error.message:'تعذر تحميل أنواع الإجازة.'});});
    return ()=>controller.abort();
  },[optionKey,manager,adding,query.enabled,from]);
  const leaveOptions=dateOptions?.key===optionKey?dateOptions.options:[];
  const validType=leaveOptions.some(option=>option.id===type)?type:leaveOptions[0]?.id??'';
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<{ id: string; action:DecisionAction; revision?:string; scope:string }>();
  const seen = useRef(requested);
  const form = useRef<HTMLFormElement>(null);
  const [pendingOnly,setPendingOnly] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  useUnsavedChangesGuard(Boolean(reason.trim() || note.trim()));
  useEffect(()=>{
    if (!requested || seen.current === requested || busy) return;
    seen.current = requested;
    void confirmUnsavedDiscard(Boolean(reason.trim() || note.trim())).then(ok=>{
      if (!ok) return;
      const s = requested.shift;
      setFrom(s.date);setTo(s.date);setPartial(!!s.start && !!s.end);setStart(s.start);setEnd(s.end);
      setAdding(true);setDecision(undefined);setNote('');setReason('');setError('');setSuccess('');
      requestAnimationFrame(()=>{form.current?.querySelector('select')?.focus();form.current?.scrollIntoView({block:'center'});});
    });
  },[requested,busy,reason,note]);
  const rows = query.rows.filter(row => pendingOnly ? waiting(row) : filter === 'ALL' || row.status === filter);
  if (manager) rows.sort((a,b)=>Number(waiting(b))-Number(waiting(a)) || Number(coverageGap(b))-Number(coverageGap(a)) || a.from.localeCompare(b.from));
  const target = rows.find(row=>row.id===decision?.id);
  useEffect(()=>{
    if (decision && (decision.scope !== query.scope || !target || target.impactRevision !== decision.revision ||
        !available(target,manager,today).includes(decision.action))) {
      setDecision(undefined);setNote('');
    }
  },[decision,target,query.scope,manager,today]);
  const period:LeavePeriod = {from,to:partial ? (from && end < start ? addDaysIso(from,1) : from) : to, ...(partial ? {start,end} : {})};
  const submit = async () => {
    setError(''); setSuccess('');
    if(!validType)return;
    const data = { ...period, type:validType, ...(reason.trim() ? { reason: reason.trim() } : {}) };
    const invalid = leavePeriodError(data);
    if (invalid) { setError(invalid); return; }
    setBusy(true);
    try {
      await apiFetch(endpoint, { method: 'POST', json: data });
      setSuccess('أُرسل طلب الإجازة للمراجعة.');
      if (from < query.from || from > query.to) onShowDate?.(from);
      setPendingOnly(false);
      setAdding(false); setReason(''); setFilter('ALL'); query.refresh(); onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر إرسال الطلب.'); }
    finally { setBusy(false); }
  };
  const update = async (id:string, payload: OfferAction | {action:DecisionAction;note?:string;impactRevision?:string}) => {
    if (busy || !query.enabled) return;
    setBusy(true); setError(''); setSuccess('');
    try {
      await apiFetch(endpoint + '/' + encodeURIComponent(id), { method: 'PATCH', json: payload });
      setSuccess(payload.action==='OFFER'?'أُرسل طلب التغطية للبديل.':'حُفظ القرار. يبقى جدول المناوبات كما هو حتى تعديل الوردية ونشرها.');
      setDecision(undefined); setNote(''); query.refresh(); onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر حفظ القرار.'); query.refresh(); }
    finally { setBusy(false); }
  };
  return <section id={manager ? 'team-leaves':'my-leaves'} tabIndex={-1} aria-label={manager ? 'إدارة الإجازات' : 'إجازاتي'} className="midone-panel midone-leave-panel grid grid-cols-[minmax(0,1fr)] min-w-0 scroll-mt-20 gap-3 rounded-2xl border border-slate-200 bg-white p-3 sm:p-4 [overflow-wrap:anywhere]">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><CalendarDays size={19} className="text-blue-700" aria-hidden="true" />{manager ? 'إدارة الإجازات' : 'إجازاتي'}</h2>
        <p className="mt-1 text-xs text-slate-600">{manager ? 'طلبات الموظفين في القسم والفترة المختارين. راجع تغطية الوردية قبل اتخاذ القرار.' : 'طلباتك الخاصة في الفترة المحددة، والإجازة المعتمدة تبقى مسجلة دون حذف مناوبتك.'}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!manager && <button type="button" className={primary} disabled={!query.enabled || busy} aria-expanded={adding} onClick={async () => {
          if(adding && !(await confirmUnsavedDiscard(Boolean(reason.trim())))) return;
          const date = today < query.from || today > query.to ? query.from : today;
          setFrom(date);setTo(date);setReason('');setPartial(false);setAdding(!adding);setError('');setSuccess('');
        }}>{adding ? 'إغلاق الطلب' : 'طلب إجازة'}</button>}
        <button type="button" className={button} disabled={!query.enabled || busy} onClick={query.refresh}><RefreshCw size={16} aria-hidden="true"/>تحديث</button>
      </div>
    </header>
    {!query.enabled && <p role="status" className="text-sm text-slate-600">اتصل بالشبكة لعرض الإجازات أو تحديثها؛ لا تُخزن أسباب الإجازات دون اتصال.</p>}
    {!manager&&!adding&&query.enabled&&<PersonalLeaveBalance userId={query.userId} date={today>=query.from&&today<=query.to?today:query.from} revision={query.revision} enabled={query.enabled}/>}
    {!manager && query.enabled && <CoverInbox offers={query.offers} busy={busy} update={update}/>}
    {adding && !manager && query.enabled && <form ref={form} className="grid min-w-0 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3" onSubmit={event => { event.preventDefault(); if (!busy) void submit(); }}>
      <fieldset disabled={busy} className="grid min-w-0 gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm font-semibold">نوع الإجازة<select className={control} value={validType} onChange={e => setType(e.target.value)}>{!leaveOptions.length&&<option value="">{dateOptions?.key!==optionKey?'جارٍ تحميل الأنواع…':dateOptions.error?'تعذّر تحميل الأنواع':'لا توجد سياسة مهيأة لهذه الفترة'}</option>}{leaveOptions.map(({id,label}) => <option value={id} key={id}>{label}</option>)}</select></label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">المدة<select className={control} value={partial ? 'partial' : 'whole'} onChange={e => setPartial(e.target.value === 'partial')}><option value="whole">يوم كامل أو عدة أيام</option><option value="partial">وردية أو ساعات محددة</option></select></label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">تاريخ البداية<GregorianDateField required className={control} type="date" value={from} onChange={e => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
        {!partial && <label className="grid min-w-0 gap-1 text-sm font-semibold">تاريخ النهاية<GregorianDateField required className={control} type="date" min={from} value={to} onChange={e => setTo(e.target.value)} /></label>}
        {partial && <><label className="grid min-w-0 gap-1 text-sm font-semibold">من الساعة<input required className={control} type="time" value={start} onChange={e => setStart(e.target.value)} /></label>
          <label className="grid min-w-0 gap-1 text-sm font-semibold">إلى الساعة<input required className={control} type="time" value={end} onChange={e => setEnd(e.target.value)} /></label></>}
      </div>
      <p className="text-xs">توقيت المحطة · <bdi>{zone}</bdi>{partial && period.to !== from && ' · تنتهي في اليوم التالي '+arabicDate(period.to)}</p>
      <ImpactPreview period={period} userId={query.userId}/>
      <PersonalLeaveBalance userId={query.userId} date={from} revision={query.revision} enabled={query.enabled} request={validType?{...period,type:validType}:undefined}/>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">ملاحظة خاصة (اختياري)<textarea className={control + ' py-2'} maxLength={500} rows={2} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <p className="text-xs text-slate-600">لا تضف معلومات صحية أو شخصية حساسة؛ تظهر الملاحظة فقط لك وللمسؤول المخوّل.</p>
      <div className="flex flex-wrap gap-2"><button type="submit" className={primary} disabled={busy||!validType}>{busy ? 'جارٍ الإرسال…' : 'إرسال طلب الإجازة'}</button><button type="button" className={button} disabled={busy} onClick={() => { setAdding(false); setReason(''); }}>إلغاء</button></div>
      </fieldset>
    </form>}
    {query.enabled && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
      <button type="button" className={pendingOnly ? primary:button} aria-pressed={pendingOnly} onClick={()=>{setPendingOnly(!pendingOnly);setFilter('ALL');}}>بانتظار المراجعة · {query.rows.filter(waiting).length}</button>
      <label className="flex items-center gap-2 text-sm">الحالة<select className={control} value={filter} onChange={e => {setPendingOnly(false);setFilter(e.target.value as LeaveStatus | 'ALL');}}><option value="ALL">الكل</option>{Object.entries(leaveStatuses).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
    </div>}
    {query.loading && <p role="status" className="text-sm text-slate-600">جارٍ تحميل طلبات الإجازة…</p>}
    {(error || query.error) && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-950">{error || query.error}</p>}
    {success && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-900">{success}</p>}
    {query.enabled && !query.loading && !query.error && !rows.length && <p className="rounded-lg bg-slate-50 p-4 text-center text-sm text-slate-600">لا توجد طلبات إجازة مطابقة للفترة والحالة المحددتين.</p>}
    <ul className="divide-y divide-slate-200">
      {rows.map(row => <li key={row.id} tabIndex={-1} className="grid min-w-0 grid-cols-[minmax(0,1fr)] gap-2 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0"><p className="break-words font-bold text-slate-900">{manager && row.userName + ' · '}{row.hrPolicy?.label||leaveTypes[row.type]||row.type}</p><p className="text-sm text-slate-700">{formatPeriod(row)}</p></div>
          <span className={'rounded-md border px-2 py-1 text-xs font-semibold ' + (row.status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : row.status === 'PENDING' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-700')}>{leaveStatuses[row.status]}</span>
        </div>
        {row.hrPolicy && <p className="text-xs text-slate-600">{row.hrPolicy.amount} {row.hrPolicy.unit==='DAYS'?'يوم':row.hrPolicy.unit==='MINUTES'?'دقيقة':'دون خصم رصيد'}{row.status==='PENDING'?' · المرحلة التالية: '+(nextHrApproval(row.hrPolicy.approval,row.hrApprovals)==='HR'?'الموارد البشرية':'مدير القسم'):''}</p>}
        {!manager&&query.enabled&&<HrAttachmentPanel requestId={row.id} stamp={query.scope+':'+row.status}/>}
        {row.reason && <p className="break-words text-sm text-slate-700">ملاحظة الطلب: {row.reason}</p>}
        {row.decidedBy && <p className="break-words text-xs text-slate-600">القرار: {row.decidedBy}{row.decidedAt && ' · ' + new Date(row.decidedAt).toLocaleString('ar',{timeZone:zone})}{row.decisionNote && ' · ' + row.decisionNote}</p>}
        {row.cancellation && <p className="text-sm text-slate-700">
          {row.cancellation.status === 'PENDING' ? 'طلب إلغاء قيد المراجعة · تظل الإجازة سارية' : row.cancellation.status === 'APPROVED' ? 'قُبل الإلغاء' : 'رُفض الإلغاء'}
          {row.cancellation.reason && ' · '+row.cancellation.reason}
          {row.cancellation.decidedBy && ' · '+row.cancellation.decidedBy}
          {row.cancellation.decisionNote && ' · '+row.cancellation.decisionNote}
        </p>}
        {manager && <CoverageImpact row={row} update={update} busy={busy || !!decision} onPrepareCover={onPrepareCover}/>}
        {manager && row.offers?.some(o=>o.status==='PENDING') && <p className="text-sm text-amber-900">بانتظار رد البديل قبل الاعتماد. يمكنك إلغاء الترشيح.</p>}
        {decision?.id !== row.id && <div className="flex flex-wrap gap-2">
          {available(row,manager,today).map(action => <button type="button"
            className={action === 'APPROVE' ? primary : button} key={action}
            disabled={busy || !!decision || (action==='APPROVE' && row.offers?.some(o=>o.status==='PENDING'))}
            aria-describedby={'leave-'+row.id}
            onClick={() => { setDecision({ id: row.id, action, revision:row.impactRevision, scope:query.scope }); setNote(''); setError(''); setSuccess(''); }}>{actions[action]}</button>)}
          <span id={'leave-'+row.id} className="sr-only">{row.userName} · {formatPeriod(row)}</span>
        </div>}
        {decision?.id === row.id && <div className="grid min-w-0 gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p tabIndex={-1} ref={el=>{if(el && document.activeElement===document.body) el.focus();}} className="text-sm font-semibold">{actions[decision.action]} · {row.userName} · {formatPeriod(row)}؟</p>
          {decision.action === 'APPROVE' && coverageGap(row) && <p className="text-sm text-amber-950">راجع نقص التغطية. يتطلب إسناد البديل حفظ مناوبته بشكل مستقل.</p>}
          {(manager || decision.action === 'REQUEST_CANCEL') && <label className="grid min-w-0 gap-1 text-sm">{manager?'ملاحظة القرار (اختياري)':'سبب طلب الإلغاء (اختياري)'}<textarea disabled={busy} maxLength={500} rows={2} className={control + ' py-2'} value={note} onChange={e => setNote(e.target.value)} /></label>}
          <div className="flex flex-wrap gap-2"><button type="button" className={primary} disabled={busy} onClick={() => void update(row.id,{action:decision.action,
            ...(decision.action==='APPROVE' && {impactRevision:decision.revision}), ...(note.trim() && { note:note.trim() })})}>تأكيد القرار</button>
          <button type="button" className={button} disabled={busy} onClick={e => {e.currentTarget.closest('li')?.focus();setDecision(undefined);setNote('');}}>إلغاء</button></div>
        </div>}
      </li>)}
    </ul>
  </section>;
}
