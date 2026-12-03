import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { securityPolicyFields, type AccountSecurityPolicy } from '../../shared/accountSecurity';
import { authClient } from '../../services/authClient';
import { confirmDialog } from '../../services/dialogs';
import { Modal } from '../common/Modal';

const input = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';
const quiet = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50';

export function AccountSecuritySettings({ onClose }: { onClose: () => void }) {
  const [policy, setPolicy] = useState<AccountSecurityPolicy>();
  const [saved, setSaved] = useState<AccountSecurityPolicy>();
  const [attemptLimit, setAttemptLimit] = useState(20);
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    void authClient.accountSecurityPolicy(abort.signal).then(result => {
      if (abort.signal.aborted) return;
      setPolicy(result.policy);
      setSaved(result.policy);
      setAttemptLimit(result.attemptLimit);
    }).catch(err => { if (!abort.signal.aborted) setError(err instanceof Error ? err.message : 'تعذّر تحميل السياسة.'); });
    return () => abort.abort();
  }, [reload]);

  const dirty = JSON.stringify(saved) !== JSON.stringify(policy);
  const close = async () => {
    if (working) return;
    if (!dirty || await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'هل تريد مغادرة سياسة الدخول دون حفظ؟',
      confirmLabel: 'مغادرة دون حفظ', cancelLabel: 'البقاء' })) onClose();
  };
  const save = async () => {
    if (!policy || !dirty || working) return;
    setWorking(true);
    setError('');
    setStatus('');
    try {
      const result = await authClient.saveAccountSecurityPolicy(policy);
      setSaved(result.policy);
      setPolicy(result.policy);
      setAttemptLimit(result.attemptLimit);
      setStatus('أكد الخادم حفظ سياسة الدخول.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر حفظ سياسة الدخول.');
    } finally { setWorking(false); }
  };
  return <Modal isOpen title="سياسة الدخول وكلمات المرور" maxWidth="2xl" onClose={() => void close()}>
    <div className="space-y-3">
      <p className="flex items-start gap-2 text-sm text-slate-700"><ShieldCheck size={18} className="mt-1 shrink-0" aria-hidden="true" />
        تطبّق على المحاولات الجديدة وكلمات المرور التي تُنشأ أو تتغيّر بعد الحفظ. تحتفظ الكلمات المؤقتة الصادرة سابقًا بموعد انتهائها.
      </p>
      {policy ? <form className="space-y-4" onSubmit={event => { event.preventDefault(); void save(); }}>
        <fieldset disabled={working} className="grid min-w-0 gap-3 sm:grid-cols-2">
          {securityPolicyFields.map(({ key, label, min, max }) => <label key={key} className="grid min-w-0 gap-1 text-sm font-semibold">{label}
            <input type="number" required min={min} max={key === 'maxAttempts' ? attemptLimit : max} step={1} className={input}
              value={Number.isFinite(policy[key]) ? policy[key] : ''} onChange={event => {
                setStatus('');
                setPolicy({ ...policy, [key]: event.target.valueAsNumber });
              }} />
          </label>)}
          <label className="grid min-w-0 gap-1 text-sm font-semibold sm:col-span-2">تعقيد كلمة المرور
            <select className={input} value={policy.complexity} onChange={event => {
              setStatus('');
              setPolicy({ ...policy, complexity: event.target.value as AccountSecurityPolicy['complexity'] });
            }}>
              <option value="length">الطول فقط</option>
              <option value="letters-and-digits">حروف وأرقام</option>
              <option value="letters-digits-symbol">حروف وأرقام ورمز خاص</option>
            </select>
          </label>
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primary} disabled={!dirty || working}>{working ? 'جارٍ الحفظ…' : 'حفظ السياسة'}</button>
          <button type="button" className={quiet} disabled={working} onClick={() => void close()}>{dirty ? 'إلغاء' : 'تم'}</button>
        </div>
      </form> : !error && <p role="status" className="text-sm">جارٍ تحميل السياسة…</p>}
      {status && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-800">{status}</p>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-800">{error}</p>}
      {!policy && error && <button type="button" className={quiet} onClick={() => setReload(n => n + 1)}>إعادة المحاولة</button>}
    </div>
  </Modal>;
}
