import { useEffect, useRef, useState } from 'react';
import { HELP_ARTICLES } from '../../content/help';
import { apiFetch } from '../../services/http';
import { practiceActions, practiceRoles, practiceSource, practiceSteps, type PracticeSession } from '../../shared/academyHandoff';

const button = 'min-h-11 rounded-lg border border-blue-200 px-3 font-semibold text-blue-800 disabled:opacity-50';
const guide = HELP_ARTICLES.find(article => article.id === 'write-story')?.sections[0];

export function PairedHandoff() {
  const [open, setOpen] = useState(false);
  const [session, setSession] = useState<PracticeSession | null>();
  const [issue, setIssue] = useState('');
  const [invite, setInvite] = useState('');
  const [source, setSource] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ controller: AbortController; action?: string } | null>(null);
  async function exchange(action?: string) {
    if (pending.current && (!action || pending.current.action)) return;
    pending.current?.controller.abort();
    const controller = new AbortController();
    pending.current = { controller, action };
    if (action) { setBusy(true); setIssue(''); }
    try {
      const next = await apiFetch<{ session: PracticeSession | null }>('/api/v1/academy/handoff', action
        ? { method: 'POST', json: { action, id: session?.id, revision: session?.revision, invite: action === 'join' ? invite.trim() : undefined,
          source: action === 'restore' ? source.trim() : undefined } } : { cache: 'no-store', signal: controller.signal });
      if (controller.signal.aborted) return;
      setSession(next.session);
      if (next.session?.paired || action === 'close') setInvite('');
      if (!next.session || next.session.step !== 2) setSource('');
    } catch (error) {
      if (!controller.signal.aborted) setIssue(error instanceof Error ? error.message : 'تعذّر الاتصال بقاعة التدريب.');
    } finally {
      if (pending.current?.controller === controller) {
        pending.current = null;
        setBusy(false);
      }
    }
  }
  useEffect(() => {
    if (!open) return;
    void exchange();
    const timer = window.setInterval(() => { if (!document.hidden) void exchange(); }, 2500);
    return () => window.clearInterval(timer);
  }, [open]);
  const action = session && practiceSteps[session.step];
  const turn = session && session.step % 2 === 0 ? 'reporter' : 'desk';
  return <details className="space-y-2 rounded-xl border bg-white p-4 text-sm" onToggle={e => setOpen(e.currentTarget.open)}>
    <summary className="cursor-pointer py-2 font-bold">بروفة مشتركة بحسابين</summary>
    <p>يشارك المراسل الرمز مع زميل الديسك في المحطة نفسها. تنتهي الجلسة خلال 30 دقيقة أو عند إعادة تشغيل الخادم. لا يُحفظ خبر أو إشعار.</p>
    {issue && <p role="alert">{issue}</p>}
    <fieldset disabled={busy} className="min-w-0 space-y-3">
      {session === null && <div className="flex flex-wrap items-end gap-2">
        <button type="button" className={button} onClick={() => void exchange('create')}>بدء البروفة كمراسل</button>
        <label>رمز البروفة<input className="block min-h-11 max-w-full rounded-lg border px-2" dir="ltr" value={invite} onChange={event => setInvite(event.target.value)} /></label>
        <button type="button" className={button} disabled={!invite.trim()} onClick={() => void exchange('join')}>انضمام الديسك</button>
      </div>}
      {session && <>
        {session.invite && <p>بانتظار الديسك · <code className="select-all break-all">{session.invite}</code></p>}
        {session.paired && action && <>
          <p role="status">دور {practiceRoles[turn]} · إعادة فتح الطريق صباحًا · المصدر {session.step < 3 ? 'غير مسجل' : practiceSource}</p>
          {session.role === turn && <div className="flex flex-wrap items-center gap-2">
            {session.step === 1 && <button type="button" className={button} onClick={() => void exchange('approve')}>اعتماد دون مصدر</button>}
            {session.step === 2 && <label>أعد إدخال المصدر من بطاقة التدريب «{practiceSource}»
              <input className="block min-h-11 max-w-full rounded-lg border px-2" maxLength={80} value={source} onChange={event => setSource(event.target.value)} /></label>}
            <button type="button" className={button} onClick={() => void exchange(action)}>{practiceActions[action]}</button>
          </div>}
        </>}
        {guide && session.log.at(-1)?.action === 'blocked' && <details className="rounded-lg bg-amber-50 p-3">
          <summary className="cursor-pointer font-bold">تعذّر التحقق من المصدر · الدليل · {guide.heading}</summary>
          <ol>{guide.steps.map(step => <li key={step}>{step}</li>)}</ol>
        </details>}
        <ol aria-label="تقرير التسليم المشترك">{session.log.map((entry, i) => <li key={i}>{practiceRoles[entry.role]} · {entry.name} · {practiceActions[entry.action]} · {entry.seconds.toFixed(1)} ث</li>)}</ol>
        <button type="button" className={button} onClick={() => void exchange('close')}>إنهاء البروفة ومسح التقرير للطرفين</button>
      </>}
    </fieldset>
  </details>;
}
