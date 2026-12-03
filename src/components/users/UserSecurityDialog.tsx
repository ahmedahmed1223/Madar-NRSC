import { useEffect, useRef, useState } from 'react';
import { Copy, KeyRound, LockKeyholeOpen } from 'lucide-react';
import type { User } from '../../types';
import type { AccountSecurityStatus } from '../../shared/accountSecurity';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { authClient } from '../../services/authClient';
import { confirmDialog } from '../../services/dialogs';
import { Modal } from '../common/Modal';

const button = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const dateLabel = (at: string) => new Intl.DateTimeFormat(appLocale(), { ...zoneOptions(), dateStyle: 'medium', timeStyle: 'short' }).format(new Date(at));

export function UserSecurityDialog({ user, onClose }: { user: User; onClose: () => void }) {
  const [security, setSecurity] = useState<AccountSecurityStatus>();
  const [issued, setIssued] = useState<{ password: string; expiresAt: string }>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const credential = useRef<HTMLInputElement>(null);
  const reload = async (signal?: AbortSignal) => {
    setLoading(true);
    setError('');
    try {
      const data = await authClient.getAccountSecurity(user.id, signal);
      if (!signal?.aborted) setSecurity(data);
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'تعذّر تحميل أمان الحساب.');
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  };
  useEffect(() => {
    const abort = new AbortController();
    void reload(abort.signal);
    return () => abort.abort();
  }, [user.id]);

  const run = async (action: 'unlock' | 'issue') => {
    if (busy || !security) return;
    setBusy(true);
    setError('');
    setStatus('');
    try {
      if (action === 'issue') {
        if (!await confirmDialog({ title: 'إصدار كلمة مرور مؤقتة', message: 'ستنتهي جلسات المستخدم الحالية، وسيُطلب منه تغيير الكلمة عند الدخول.', confirmLabel: 'إصدار الكلمة', cancelLabel: 'إلغاء' })) return;
        setIssued(await authClient.issueTemporaryPassword(user.id));
      } else {
        await authClient.unlockUser(user.id);
        setStatus('رُفع قفل الدخول وصُفّرت المحاولات.');
      }
      await reload();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر تنفيذ الإجراء.');
    } finally { setBusy(false); }
  };

  return <Modal isOpen title="أمان الحساب" subtitle={user.fullName} onClose={() => { if (!busy) onClose(); }} maxWidth="lg">
    <div className="space-y-3">
      {loading && <p role="status" className="text-sm">جارٍ تحديث حالة الحساب…</p>}
      {security && <>
        <dl className="grid min-w-0 gap-3 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm sm:grid-cols-2">
          <div><dt className="text-slate-600">حالة الحساب</dt><dd className="font-semibold">{user.isActive === false ? 'مجمّد إداريًا' : 'نشط'}</dd></div>
          <div><dt className="text-slate-600">قفل تسجيل الدخول</dt><dd className="font-semibold">{security.lockedUntil ? 'مقفول حتى ' + dateLabel(security.lockedUntil) : 'مفتوح'}</dd></div>
          <div><dt className="text-slate-600">المحاولات المسجّلة</dt><dd className="font-mono tabular-nums">{security.failedAttempts}</dd></div>
          <div><dt className="text-slate-600">كلمة المرور</dt><dd className="font-semibold">
            {!security.hasPassword ? 'لم تُعيّن' : !security.mustChangePassword ? 'شخصية' : security.temporaryExpiresAt ?
              (Date.parse(security.temporaryExpiresAt) <= Date.now() ? 'انتهت في ' : 'مؤقتة حتى ') + dateLabel(security.temporaryExpiresAt) : 'مطلوب تغييرها'}
          </dd></div>
        </dl>
        <div className="flex flex-wrap gap-2">
          {security.canUnlock && <button type="button" className={button} disabled={busy || loading || (!security.lockedUntil && !security.failedAttempts)} onClick={() => void run('unlock')}>
            <LockKeyholeOpen size={17} aria-hidden="true" /> فك القفل وتصفير المحاولات
          </button>}
          {security.canIssueTemporaryPassword && <button type="button" className={button} disabled={busy || loading} onClick={() => void run('issue')}>
            <KeyRound size={17} aria-hidden="true" /> إصدار كلمة مرور مؤقتة
          </button>}
          <button type="button" className={button} disabled={busy || loading} onClick={() => void reload()}>تحديث الحالة</button>
        </div>
      </>}
      {issued && <div className="space-y-2 rounded-lg border border-blue-200 bg-blue-50 p-3">
        <label className="grid gap-1 text-sm font-bold">كلمة المرور المؤقتة
          <input ref={credential} readOnly dir="ltr" className="min-h-11 w-full rounded-md border border-slate-300 bg-white px-2 text-sm font-mono" value={issued.password} />
        </label>
        <p className="text-sm">صالحة حتى {dateLabel(issued.expiresAt)}. سلّمها إلى صاحب الحساب عبر قناة آمنة.</p>
        <button type="button" className={button} onClick={async () => {
          try { await navigator.clipboard.writeText(issued.password); setStatus('نُسخت كلمة المرور المؤقتة.'); }
          catch { credential.current?.select(); setStatus('حُدّدت كلمة المرور للنسخ.'); }
        }}><Copy size={16} aria-hidden="true" /> نسخ كلمة المرور</button>
      </div>}
      {status && <p role="status" className="text-sm font-semibold text-emerald-800">{status}</p>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-800">{error}</p>}
      {!security && error && <button type="button" className={button} onClick={() => void reload()}>إعادة المحاولة</button>}
    </div>
  </Modal>;
}
