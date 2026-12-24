import { useEffect, useState } from 'react';
import { CalendarDays, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { arabicDate } from '../../shared/dates';
import { leavePeriodError, leaveStatuses, leaveTypes, type ApprovedLeave, type LeaveRequest, type LeaveStatus, type LeaveType } from '../../shared/rosterLeaves';

const endpoint = '/api/v1/roster-leaves';
const control = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const button = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-40';
const primary = 'inline-flex min-h-11 items-center justify-center rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-40';

export function useRosterLeaves(userId: string, from: string, to: string, departmentId?: string, enabled = true) {
  const scope = JSON.stringify([userId, from, to, departmentId, enabled]);
  const [response, setResponse] = useState<{ key: string; rows: LeaveRequest[]; error?: string }>();
  const [revision, setRevision] = useState(0);
  const refresh = () => setRevision(n => n + 1);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const query = new URLSearchParams({ from, to, ...(departmentId ? { departmentId } : {}) });
    void apiFetch<{ rows: LeaveRequest[] }>(endpoint + '?' + query, { signal: controller.signal })
      .then(result => { if (!controller.signal.aborted) setResponse({ key: scope, rows: result.rows }); })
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
  return { rows: current?.rows ?? [], error: current?.error, loading: enabled && !current, refresh, enabled };
}
export function useRosterAvailability(userId: string, from: string, to: string, enabled: boolean) {
  const scope = JSON.stringify([userId,from,to,enabled]);
  const [data,setData] = useState<{ key:string; rows:ApprovedLeave[]; userIds:string[] }>();
  const [revision,setRevision] = useState(0);
  const refresh = () => setRevision(n=>n+1);
  useEffect(()=>{
    if (!enabled) return;
    const controller = new AbortController();
    void apiFetch<{ rows:ApprovedLeave[]; userIds:string[] }>(endpoint + '/availability?' + new URLSearchParams({from,to}), {signal:controller.signal})
      .then(result=>{if(!controller.signal.aborted)setData({key:scope,...result});})
      .catch(()=>{if(!controller.signal.aborted)setData(undefined);});
    return ()=>controller.abort();
  },[scope,revision,enabled,from,to]);
  useEffect(()=>{if(!enabled)return; window.addEventListener('focus',refresh); const t=window.setInterval(refresh,60000); return ()=>{window.removeEventListener('focus',refresh); window.clearInterval(t);};},[enabled]);
  const current = enabled && data?.key === scope ? data : undefined;
  return {rows:current?.rows??[], userIds:current?.userIds??[], verified:!!current, refresh};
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

export function RosterLeavePanel({ query, manager = false, today, onChanged }: { query: RosterLeaveQuery; manager?: boolean; today: string; onChanged?: () => void }) {
  const [filter, setFilter] = useState<LeaveStatus | 'ALL'>('ALL');
  const [adding, setAdding] = useState(false);
  const [from, setFrom] = useState(today);
  const [to, setTo] = useState(today);
  const [partial, setPartial] = useState(false);
  const [start, setStart] = useState('09:00');
  const [end, setEnd] = useState('12:00');
  const [type, setType] = useState<LeaveType>('ANNUAL');
  const [reason, setReason] = useState('');
  const [decision, setDecision] = useState<{ id: string; action: 'APPROVE' | 'REJECT' | 'WITHDRAW' }>();
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [success, setSuccess] = useState('');
  const rows = query.rows.filter(row => filter === 'ALL' || row.status === filter);
  const submit = async () => {
    setError(''); setSuccess('');
    const data = { from, to: partial ? from : to, type, ...(partial ? { start, end } : {}), ...(reason.trim() ? { reason: reason.trim() } : {}) };
    const invalid = leavePeriodError(data);
    if (invalid) { setError(invalid); return; }
    setBusy(true);
    try {
      await apiFetch(endpoint, { method: 'POST', json: data });
      setSuccess('أُرسل طلب الإجازة للمراجعة. اختر فترته في الجدول إذا كانت مختلفة عن الفترة المعروضة.');
      setAdding(false); setReason(''); setFilter('ALL'); query.refresh(); onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر إرسال الطلب.'); }
    finally { setBusy(false); }
  };
  const resolve = async () => {
    if (!decision) return;
    setBusy(true); setError(''); setSuccess('');
    try {
      await apiFetch(endpoint + '/' + encodeURIComponent(decision.id), { method: 'PATCH', json: { action: decision.action, ...(note.trim() && { note: note.trim() }) } });
      setSuccess('تم تحديث حالة الطلب. لم تُعدّل المناوبات تلقائيًا.');
      setDecision(undefined); setNote(''); query.refresh(); onChanged?.();
    } catch (e) { setError(e instanceof Error ? e.message : 'تعذّر حفظ القرار.'); }
    finally { setBusy(false); }
  };
  return <section aria-label={manager ? 'إدارة الإجازات' : 'إجازاتي'} className="midone-panel midone-leave-panel grid min-w-0 gap-3 rounded-2xl border border-slate-200 bg-white p-4">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-lg font-bold text-slate-900"><CalendarDays size={19} className="text-blue-700" aria-hidden="true" />{manager ? 'إدارة الإجازات' : 'إجازاتي'}</h2>
        <p className="mt-1 text-xs text-slate-600">{manager ? 'طلبات الموظفين في القسم والفترة المختارين. راجع تغطية الوردية قبل اتخاذ القرار.' : 'طلباتك الخاصة في الفترة المحددة، والإجازة المعتمدة تبقى مسجلة دون حذف مناوبتك.'}</p>
      </div>
      <div className="flex flex-wrap gap-2">
        {!manager && <button type="button" className={primary} disabled={!query.enabled || busy} aria-expanded={adding} onClick={() => { setAdding(v => !v); setError(''); }}>{adding ? 'إغلاق الطلب' : 'طلب إجازة'}</button>}
        <button type="button" className={button} disabled={!query.enabled || busy} onClick={query.refresh}><RefreshCw size={16} aria-hidden="true"/>تحديث</button>
      </div>
    </header>
    {!query.enabled && <p role="status" className="text-sm text-slate-600">اتصل بالشبكة لعرض الإجازات أو تحديثها؛ لا تُخزن أسباب الإجازات دون اتصال.</p>}
    {adding && !manager && query.enabled && <form className="grid gap-3 rounded-xl border border-slate-200 bg-slate-50 p-3" onSubmit={event => { event.preventDefault(); if (!busy) void submit(); }}>
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm font-semibold">نوع الإجازة<select className={control} value={type} onChange={e => setType(e.target.value as LeaveType)}>{Object.entries(leaveTypes).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">المدة<select className={control} value={partial ? 'partial' : 'whole'} onChange={e => setPartial(e.target.value === 'partial')}><option value="whole">يوم كامل أو عدة أيام</option><option value="partial">جزء من يوم</option></select></label>
        <label className="grid min-w-0 gap-1 text-sm font-semibold">تاريخ البداية<input required className={control} type="date" value={from} onChange={e => { setFrom(e.target.value); if (to < e.target.value) setTo(e.target.value); }} /></label>
        {!partial && <label className="grid min-w-0 gap-1 text-sm font-semibold">تاريخ النهاية<input required className={control} type="date" min={from} value={to} onChange={e => setTo(e.target.value)} /></label>}
        {partial && <><label className="grid min-w-0 gap-1 text-sm font-semibold">من الساعة<input required className={control} type="time" value={start} onChange={e => setStart(e.target.value)} /></label>
          <label className="grid min-w-0 gap-1 text-sm font-semibold">إلى الساعة<input required className={control} type="time" value={end} onChange={e => setEnd(e.target.value)} /></label></>}
      </div>
      <label className="grid min-w-0 gap-1 text-sm font-semibold">ملاحظة خاصة (اختياري)<textarea className={control + ' py-2'} maxLength={500} rows={2} value={reason} onChange={e => setReason(e.target.value)} /></label>
      <p className="text-xs text-slate-600">لا تضف معلومات صحية أو شخصية حساسة؛ تظهر الملاحظة فقط لك وللمسؤول المخوّل.</p>
      <div className="flex flex-wrap gap-2"><button type="submit" className={primary} disabled={busy}>{busy ? 'جارٍ الإرسال…' : 'إرسال طلب الإجازة'}</button><button type="button" className={button} disabled={busy} onClick={() => { setAdding(false); setReason(''); }}>إلغاء</button></div>
    </form>}
    {query.enabled && <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3">
      <p className="text-sm font-semibold">بانتظار المراجعة: {query.rows.filter(row => row.status === 'PENDING').length}</p>
      <label className="flex items-center gap-2 text-sm">الحالة<select className={control} value={filter} onChange={e => setFilter(e.target.value as LeaveStatus | 'ALL')}><option value="ALL">الكل</option>{Object.entries(leaveStatuses).map(([id, label]) => <option value={id} key={id}>{label}</option>)}</select></label>
    </div>}
    {query.loading && <p role="status" className="text-sm text-slate-600">جارٍ تحميل طلبات الإجازة…</p>}
    {(error || query.error) && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-2 text-sm text-amber-950">{error || query.error}</p>}
    {success && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-900">{success}</p>}
    {query.enabled && !query.loading && !query.error && !rows.length && <p className="rounded-lg bg-slate-50 p-4 text-center text-sm text-slate-600">لا توجد طلبات إجازة مطابقة للفترة والحالة المحددتين.</p>}
    <ul className="divide-y divide-slate-200">
      {rows.map(row => <li key={row.id} className="grid gap-2 py-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0"><p className="break-words font-bold text-slate-900">{manager && row.userName + ' · '}{leaveTypes[row.type]}</p><p className="text-sm text-slate-700">{formatPeriod(row)}</p></div>
          <span className={'rounded-md border px-2 py-1 text-xs font-semibold ' + (row.status === 'APPROVED' ? 'border-emerald-200 bg-emerald-50 text-emerald-900' : row.status === 'PENDING' ? 'border-amber-200 bg-amber-50 text-amber-900' : 'border-slate-200 bg-slate-50 text-slate-700')}>{leaveStatuses[row.status]}</span>
        </div>
        {row.reason && <p className="break-words text-sm text-slate-700">ملاحظة الطلب: {row.reason}</p>}
        {row.decidedBy && <p className="break-words text-xs text-slate-600">القرار: {row.decidedBy}{row.decidedAt && ' · ' + new Date(row.decidedAt).toLocaleString('ar')}{row.decisionNote && ' · ' + row.decisionNote}</p>}
        {manager && row.affectedShifts && <details className="rounded-lg border border-slate-200 p-2 text-sm" open={row.status === 'PENDING' && row.affectedShifts.some(shift => shift.remainingCoverage === 0)}>
          <summary className="cursor-pointer font-semibold">الورديات المتأثرة ({row.affectedShifts.length})</summary>
          {!row.affectedShifts.length && <p className="mt-2 text-slate-600">لا يتداخل الطلب مع وردية مجدولة.</p>}
          {row.affectedShifts.map(shift => <div key={shift.id} className="mt-2 rounded-md bg-slate-50 p-2">
            <p className="font-semibold">{arabicDate(shift.date)} · {shift.label} · <bdi dir="ltr">{shift.start}–{shift.end}</bdi></p>
            <p>{shift.remainingCoverage === 0 ? 'تنبيه: لا تغطية أخرى ظاهرة للوردية' : 'الزملاء المجدولون المتاحون: ' + shift.remainingCoverage}</p>
            <p className="break-words text-xs text-slate-600">بدلاء محتملون: {shift.alternatives?.map(peer => peer.name).join('، ') || 'لا اقتراح متاح'} · الترشيح لا يعد تعيينًا.</p>
          </div>)}
        </details>}
        {row.status === 'PENDING' && decision?.id !== row.id && <div className="flex flex-wrap gap-2">
          {(manager ? ['APPROVE', 'REJECT'] as const : ['WITHDRAW'] as const).map(action => <button type="button" className={action === 'APPROVE' ? primary : button} key={action} disabled={busy || !!decision} onClick={() => { setDecision({ id: row.id, action }); setNote(''); setError(''); }}>{action === 'APPROVE' ? 'اعتماد' : action === 'REJECT' ? 'رفض' : 'سحب الطلب'}</button>)}
        </div>}
        {decision?.id === row.id && <div className="grid gap-2 rounded-xl border border-slate-200 bg-slate-50 p-3">
          <p className="text-sm font-semibold">{decision.action === 'APPROVE' ? 'تأكيد اعتماد الإجازة' : decision.action === 'REJECT' ? 'تأكيد رفض الإجازة' : 'تأكيد سحب الطلب'}؟</p>
          {manager && <label className="grid gap-1 text-sm">ملاحظة القرار (اختياري)<textarea maxLength={500} rows={2} className={control + ' py-2'} value={note} onChange={e => setNote(e.target.value)} /></label>}
          <div className="flex flex-wrap gap-2"><button type="button" className={primary} disabled={busy} onClick={() => void resolve()}>تأكيد القرار</button><button type="button" className={button} disabled={busy} onClick={() => setDecision(undefined)}>إلغاء</button></div>
        </div>}
      </li>)}
    </ul>
  </section>;
}
