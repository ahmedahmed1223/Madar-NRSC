import { useEffect, useRef, useState } from 'react';
import { confirmUnsavedDiscard } from '../../hooks/useUnsavedChangesGuard';
import { ArrowLeftRight } from 'lucide-react';
import { arabicDate } from '../../shared/dates';
import { rosterHours } from '../../shared/roster';
import type { RosterSwapRequest, RosterSwapResponse } from '../../shared/rosterCenter';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { rosterButton, rosterInput, rosterLabel, rosterPanel, rosterPrimary } from './RosterPlanEditor';

const endpoint = '/api/v1/roster-center/swaps';
const statuses: Record<RosterSwapRequest['status'], string> = { PENDING: 'بانتظار الزميل', ACCEPTED: 'بانتظار المدير', DECLINED: 'رفض الزميل', APPROVED: 'معتمد', REJECTED: 'رفض المدير', WITHDRAWN: 'مسحوب' };
const actions = { ACCEPT: 'قبول الطلب', DECLINE: 'رفض الطلب', APPROVE: 'اعتماد التبديل', REJECT: 'رفض التبديل', WITHDRAW: 'سحب الطلب' } as const;
type Action = keyof typeof actions;
type ShiftSnapshot = NonNullable<RosterSwapRequest['sourceShift']>;
const snapshotLabel = (shift?: ShiftSnapshot) => shift ? [shift.label, arabicDate(shift.date), shift.start + ' – ' + shift.end, shift.end < shift.start && 'حتى اليوم التالي'].filter(Boolean).join(' · ') : 'تفاصيل الوردية غير متاحة؛ حدّث الطلب قبل اتخاذ قرار.';
const reasonText = (reason: unknown) => reason instanceof Error ? reason.message : 'تعذر الاتصال بالخادم.';

export function RosterSwapList({ rows, manager, userId, online, onChanged, onOpenDate }: { rows: RosterSwapRequest[]; manager?: boolean; userId?: string; online: boolean; onChanged: () => void; onOpenDate?: (date: string) => void }) {
  const [working, setWorking] = useState('');
  const [error, setError] = useState('');
  const [onlyOpen, setOnlyOpen] = useState(false);
  const pending = rows.filter(row => row.status === 'PENDING' || row.status === 'ACCEPTED');
  const visible = onlyOpen ? pending : rows;
  async function decide(row: RosterSwapRequest, action: Action) {
    if (working || !online || ((action === 'ACCEPT' || action === 'APPROVE') && (!row.sourceShift || row.targetEntryId && !row.targetShift))) return;
    if (!await confirmDialog({ title: actions[action], message: `${actions[action]} ${row.targetEntryId ? 'لتبادل ورديتين' : 'لنقل مناوبة'}: ${row.sourceName} يوم ${arabicDate(row.date)} مع ${row.targetName}${row.targetDate ? ' يوم ' + arabicDate(row.targetDate) : ''}؟\nوردية ${row.sourceName}: ${snapshotLabel(row.sourceShift)}${row.targetEntryId ? '\nوردية ' + row.targetName + ': ' + snapshotLabel(row.targetShift) : ''}`, confirmLabel: actions[action], focusCancel: true })) return;
    setWorking(row.id); setError('');
    try { await apiFetch(`${endpoint}/${encodeURIComponent(row.id)}`, { method: 'PATCH', json: { action, revision: row.revision } }); onChanged(); }
    catch (reason) { setError(reasonText(reason)); }
    finally { setWorking(''); }
  }
  return <section className={'space-y-3 midone-panel ' + rosterPanel} aria-label="طلبات تبديل المناوبات"><h3 className="font-bold">طلبات تبديل المناوبات</h3><p className="text-sm text-slate-600">تبقى المناوبات الأصلية كما هي حتى قبول الزميل واعتماد المدير من الخادم.</p>
    <label className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"><input type="checkbox" checked={onlyOpen} onChange={event => setOnlyOpen(event.target.checked)}/>الطلبات المفتوحة فقط ({pending.length})</label>
    {manager && <p className="text-sm text-slate-600">بانتظار قبول الزميل: {pending.filter(row => row.status === 'PENDING').length} · تنتظر قرار المدير: {pending.filter(row => row.status === 'ACCEPTED').length}</p>}
    {!visible.length && <p className="text-sm text-slate-600">لا طلبات تبديل في العرض المحدد.</p>}
    {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error} <button className={rosterButton} type="button" onClick={onChanged} disabled={!!working}>تحديث الطلبات</button></p>}
    <ul className="divide-y divide-slate-200">{visible.map(row => {
      const options: Action[] = [];
      if (row.status === 'PENDING' && row.targetUserId === userId) options.push('ACCEPT', 'DECLINE');
      if ((row.status === 'PENDING' || row.status === 'ACCEPTED') && row.sourceUserId === userId) options.push('WITHDRAW');
      if (manager && row.sourceUserId !== userId && row.targetUserId !== userId) {
        if (row.status === 'ACCEPTED') options.push('APPROVE');
        if (row.status === 'PENDING' || row.status === 'ACCEPTED') options.push('REJECT');
      }
      return <li key={row.id} className="grid min-w-0 gap-2 py-3 lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center"><div className="min-w-0 break-words"><p className="font-semibold">{row.sourceName} <ArrowLeftRight size={15} aria-hidden="true" className="inline text-slate-600" /> {row.targetName}</p><p className="text-sm text-slate-600">{row.targetEntryId ? 'تبادل ورديتين' : 'نقل وردية واحدة'} · {arabicDate(row.date)}{row.targetDate && ' ↔ ' + arabicDate(row.targetDate)}{row.note ? ' · ' + row.note : ''}</p><dl className="mt-2 grid gap-1 text-xs sm:grid-cols-2"><div className="min-w-0 rounded-lg border border-slate-200 p-2"><dt className="font-semibold">وردية {row.sourceName}</dt><dd>{snapshotLabel(row.sourceShift)}</dd>{onOpenDate && <button type="button" className="min-h-11 text-blue-700 underline" onClick={() => onOpenDate(row.date)}>عرض يوم الوردية</button>}</div>{row.targetEntryId && <div className="min-w-0 rounded-lg border border-slate-200 p-2"><dt className="font-semibold">وردية {row.targetName}</dt><dd>{snapshotLabel(row.targetShift)}</dd>{onOpenDate && row.targetDate && <button type="button" className="min-h-11 text-blue-700 underline" onClick={() => onOpenDate(row.targetDate!)}>عرض يوم الوردية المقابلة</button>}</div>}</dl>{row.decidedAt && <p className="text-xs text-slate-600">آخر قرار: <time dateTime={row.decidedAt}>{new Date(row.decidedAt).toLocaleString('ar', { dateStyle: 'short', timeStyle: 'short' })}</time>{row.decidedBy && ' · ' + row.decidedBy}</p>}</div>
        <div className="flex flex-wrap items-center gap-2"><span className={'rounded-lg px-2 py-1 text-xs font-bold ' + (row.status === 'APPROVED' ? 'bg-emerald-50 text-emerald-800' : row.status === 'PENDING' || row.status === 'ACCEPTED' ? 'bg-amber-50 text-amber-900' : 'bg-slate-100 text-slate-700')}>{statuses[row.status]}</span>{options.map(action => <button key={action} className={action === 'ACCEPT' || action === 'APPROVE' ? rosterPrimary : rosterButton} type="button" disabled={!!working || !online || ((action === 'ACCEPT' || action === 'APPROVE') && (!row.sourceShift || row.targetEntryId && !row.targetShift))} onClick={() => void decide(row, action)}>{actions[action]}</button>)}</div></li>;
    })}</ul>
  </section>;
}

export function PersonalRosterSwapPanel({ userId, from, to, online, onChanged, requested }: { userId: string; from: string; to: string; online: boolean; onChanged: () => void; requested?: {shift:{id:string}} }) {
  const [expanded, setExpanded] = useState(false);
  const scope = `${userId}:${from}:${to}`;
  const [loaded, setLoaded] = useState<{ scope: string; data: RosterSwapResponse }>();
  const [generation, setGeneration] = useState(0);
  const [sourceEntryId, setSourceEntryId] = useState('');
  const [targetUserId, setTargetUserId] = useState('');
  const [targetEntryId, setTargetEntryId] = useState('');
  const [reciprocal, setReciprocal] = useState(false);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const data = loaded?.scope === scope ? loaded.data : undefined;
  const [wanted, setWanted] = useState('');
  const handled = useRef(requested);
  useEffect(() => {
    if (!requested || requested === handled.current || busy) return;
    handled.current = requested;
    void confirmUnsavedDiscard(Boolean(note || targetUserId)).then(ok => {
      if (!ok) return;
      setNote(''); setReciprocal(false); setExpanded(true); setWanted(requested.shift.id);
      setGeneration(n => n + 1);
    });
  }, [requested, busy, note, targetUserId]);
  useEffect(() => {
    if (!data || !wanted) return;
    if (data.ownEntries.some(row => row.id === wanted)) setSourceEntryId(wanted);
    else setError('هذه الوردية غير متاحة للتبديل حاليًا.');
    setWanted('');
    const source = document.querySelector<HTMLSelectElement>('select[aria-label="الوردية المستقبلية"]');
    source?.focus(); source?.scrollIntoView({block:'center'});
  }, [data, wanted]);
  useEffect(() => {
    if (!expanded || !online) return;
    const controller = new AbortController(); setError(''); setLoaded(undefined);
    void apiFetch<RosterSwapResponse>(`${endpoint}?${new URLSearchParams({ from, to })}`, { signal: controller.signal }).then(next => { if (!controller.signal.aborted) { setLoaded({ scope, data: next }); setSourceEntryId(''); setTargetUserId(''); setTargetEntryId(''); } }).catch(reason => { if (!controller.signal.aborted) setError(reasonText(reason)); });
    return () => controller.abort();
  }, [scope, from, to, expanded, online, generation]);
  const reload = () => { setGeneration(value => value + 1); onChanged(); };
  return <section className={'space-y-3 midone-panel ' + rosterPanel} aria-label="تبديل مناوباتي"><header className="flex flex-wrap items-center justify-between gap-2"><div><h2 className="font-bold">تبديل مناوباتي</h2><p className="text-sm text-slate-600">اطلب تبديل وردية مستقبلية مع زميل متاح ضمن نطاقك.</p></div><button type="button" className={rosterButton} aria-expanded={expanded} onClick={() => setExpanded(value => !value)}>{expanded ? 'إخفاء طلبات التبديل' : 'فتح طلبات التبديل'}</button></header>
    {expanded && <>{!online ? <p role="status" className="text-sm text-amber-800">تحتاج طلبات التبديل اتصالاً بالشبكة.</p> : <>
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-3 text-sm text-rose-800">{error} <button className={rosterButton} type="button" onClick={reload} disabled={busy}>تحديث الطلبات</button></p>}
      {!data && !error && <p role="status" className="text-sm">جارٍ تحميل طلبات التبديل…</p>}
      {data && <><form className="space-y-3 border-t border-slate-200 pt-3" onSubmit={async event => {
        event.preventDefault(); if (!sourceEntryId || !targetUserId || reciprocal && !targetEntryId || busy || !online) return;
        setBusy(true); setError('');
        try { await apiFetch(endpoint, { method: 'POST', json: { sourceEntryId, targetUserId, ...(reciprocal ? { targetEntryId } : {}), note: note.trim() || undefined } }); setNote(''); reload(); }
        catch (reason) { setError(reasonText(reason)); } finally { setBusy(false); }
      }}><h3 className="font-bold">طلب تبديل جديد</h3><fieldset disabled={busy} className="grid min-w-0 gap-3 sm:grid-cols-2"><fieldset className="flex min-w-0 flex-wrap gap-2 sm:col-span-2"><legend className="font-semibold text-sm">طريقة التبديل</legend><label className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"><input type="radio" name="swap-kind" checked={!reciprocal} onChange={() => { setReciprocal(false); setTargetEntryId(''); }}/>نقل ورديتي إلى زميل</label><label className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-200 px-3 text-sm"><input type="radio" name="swap-kind" checked={reciprocal} onChange={() => setReciprocal(true)}/>تبادل ورديتين</label></fieldset><label className={rosterLabel}>الوردية المستقبلية<select aria-label="الوردية المستقبلية" required className={rosterInput} value={sourceEntryId} onChange={event => setSourceEntryId(event.target.value)}><option value="">اختر الوردية</option>{data.ownEntries.map(row => { const hours = rosterHours(row); return <option key={row.id} value={row.id}>{arabicDate(row.date)} · {hours?.label ?? row.shift} · {hours?.start} – {hours?.end}</option>; })}</select></label><label className={rosterLabel}>الزميل<select aria-label="الزميل" required className={rosterInput} value={targetUserId} onChange={event => { setTargetUserId(event.target.value); setTargetEntryId(''); }}><option value="">اختر الزميل</option>{data.eligibleTargets.map(item => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label>{reciprocal && <label className={rosterLabel + ' sm:col-span-2'}>وردية الزميل المقابلة<select aria-label="وردية الزميل المقابلة" required className={rosterInput} value={targetEntryId} onChange={event => setTargetEntryId(event.target.value)} disabled={!targetUserId}><option value="">اختر وردية الزميل</option>{data.eligibleTargetEntries.filter(item => item.userId === targetUserId).map(item => { const hours = rosterHours(item); return <option key={item.id} value={item.id}>{arabicDate(item.date)} · {hours?.label ?? item.shift} · {hours?.start} – {hours?.end}</option>; })}</select><small className="text-xs text-slate-600">يراجع الخادم تعارُض الوردّيتين قبل أن تُعتمدا.</small></label>}<label className={rosterLabel + ' sm:col-span-2'}>سبب الطلب (اختياري)<textarea className={rosterInput + ' py-2'} maxLength={500} value={note} onChange={event => setNote(event.target.value)} /></label></fieldset>
        {(!data.ownEntries.length || !data.eligibleTargets.length) && <p className="text-sm text-slate-600">لا توجد وردية مستقبلية أو زميل مؤهل للتبديل في هذه الفترة.</p>}<button type="submit" className={rosterPrimary} disabled={!sourceEntryId || !targetUserId || reciprocal && !targetEntryId || busy}>إرسال الطلب</button></form><RosterSwapList key={scope} rows={data.rows} userId={userId} online={online} onChanged={reload} /></>}
    </>}</>}
  </section>;
}
