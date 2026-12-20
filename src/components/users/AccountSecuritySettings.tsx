import { useEffect, useState } from 'react';
import { ShieldCheck } from 'lucide-react';
import { securityPolicyFields, type AccountSecurityPolicy, type AccountPolicySnapshot } from '../../shared/accountSecurity';
import { MAX_PASSWORD_WORDS, MIN_PASSWORD_WORDS, PASSWORD_CHARACTER_RULES, passwordCharacterClasses } from '../../shared/passwords';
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
  const [snapshot, setSnapshot] = useState<AccountPolicySnapshot>();
  const [working, setWorking] = useState(false);
  const [error, setError] = useState('');
  const [status, setStatus] = useState('');
  const [reload, setReload] = useState(0);
  useEffect(() => {
    const abort = new AbortController();
    setError('');
    void authClient.accountSecurityPolicy(abort.signal).then(result => {
      if (abort.signal.aborted) return;
      setSnapshot(result);
      setPolicy(result.policy);
      setSaved(result.policy);
      setAttemptLimit(result.attemptLimit);
    }).catch(err => { if (!abort.signal.aborted) setError(err instanceof Error ? err.message : 'تعذّر تحميل السياسة.'); });
    return () => abort.abort();
  }, [reload]);

  const dirty = JSON.stringify(saved) !== JSON.stringify(policy);
  const customIncomplete = policy?.complexity === 'custom' && !policy.requiredClasses?.length;
  const close = async () => {
    if (working) return;
    if (!dirty || await confirmDialog({ title: 'تغييرات غير محفوظة', message: 'هل تريد مغادرة سياسة الدخول دون حفظ؟',
      confirmLabel: 'مغادرة دون حفظ', cancelLabel: 'البقاء' })) onClose();
  };
  const save = async () => {
    if (!policy || !snapshot || !dirty || working || customIncomplete) return;
    if (!!policy.requirePrivilegedTotp !== !!saved?.requirePrivilegedTotp && !await confirmDialog({
      title: policy.requirePrivilegedTotp ? 'إلزام التحقق بخطوتين' : 'إيقاف إلزام التحقق بخطوتين',
      message: policy.requirePrivilegedTotp
        ? 'ستحتاج الحسابات إلى تفعيل التحقق قبل منح الصلاحيات العليا. لن يمكن تصفير التحقق لحساب مشمول قبل سحب هذه الصلاحيات.'
        : 'ستبقى حسابات الموظفين المحمية كما هي، ويمكن منح الصلاحيات العليا دون إلزام بتفعيل التحقق.',
      confirmLabel: 'حفظ السياسة', cancelLabel: 'رجوع', danger: !policy.requirePrivilegedTotp,
    })) return;
    setWorking(true);
    setError('');
    setStatus('');
    try {
      const result = await authClient.saveAccountSecurityPolicy(policy, snapshot.version);
      setSnapshot(result);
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
        {snapshot?.totp && <fieldset className="space-y-2 rounded-lg border border-slate-200 p-3 text-sm" disabled={working}>
          <legend className="px-1 font-semibold">حماية الصلاحيات العليا</legend>
          <label className="flex min-h-11 items-center gap-2 font-semibold">
            <input type="checkbox" checked={!!policy.requirePrivilegedTotp} className="size-5 shrink-0 accent-blue-700"
              disabled={!saved?.requirePrivilegedTotp && !snapshot.totp.canEnable}
              onChange={event => {
                setStatus('');
                const required = event.target.checked;
                setPolicy({ ...policy, requirePrivilegedTotp: required === !!saved?.requirePrivilegedTotp ? saved?.requirePrivilegedTotp : required });
              }} />
            إلزام التحقق بخطوتين للإدارة ومن يملك اعتماد الأخبار أو نشرها
          </label>
          <p className="text-slate-700">الحسابات المشمولة {snapshot.totp.covered} · دون تحقق {snapshot.totp.missing} · مديرو الاستعادة المتاحون {snapshot.totp.recoveryAdmins}</p>
          <p className="text-xs leading-relaxed text-slate-600">
            {saved?.requirePrivilegedTotp
              ? 'لترقية موظف، يفعّل أولًا التحقق من قائمة حسابه. عند فقدان الجهاز، يسحب مدير آخر الصلاحيات المشمولة مؤقتًا قبل إعادة التهيئة.'
              : 'للتفعيل، يجب تجهيز كل الحسابات المشمولة وتوفير حسابين نشطين لمدير النظام العام، بكلمات مرور دائمة ودون قفل دخول. مدير النظام العام وحده يستطيع استعادة حساب مدير آخر.'}
          </p>
          {!dirty && <button type="button" className={quiet} onClick={() => { setSnapshot(undefined); setPolicy(undefined); setReload(n => n + 1); }}>تحديث الجاهزية</button>}
        </fieldset>}
        <fieldset disabled={working} className="grid min-w-0 gap-3 sm:grid-cols-2">
          {securityPolicyFields.map(({ key, label, min, max }) => <label key={key} className="grid min-w-0 gap-1 text-sm font-semibold">{label}
            <input type="number" required min={min} max={key === 'maxAttempts' ? attemptLimit : max} step={1} className={input}
              value={Number.isFinite(policy[key]) ? policy[key] : ''} onChange={event => {
                setStatus('');
                setPolicy({ ...policy, [key]: event.target.valueAsNumber });
              }} />
          </label>)}
          <label className="grid min-w-0 gap-1 text-sm font-semibold">الحد الأدنى لعدد الكلمات (اختياري)
            <input type="number" min={MIN_PASSWORD_WORDS} max={MAX_PASSWORD_WORDS} step={1} className={input}
              value={policy.minWords ?? ''} placeholder="دون حد لعدد الكلمات" aria-describedby="password-word-rule"
              onChange={event => {
                setStatus('');
                setPolicy({ ...policy, minWords: event.target.value ? event.target.valueAsNumber : undefined });
              }} />
            <span id="password-word-rule" className="text-xs font-normal text-slate-600">تفصل بين الكلمات مسافات.</span>
          </label>
          <label className="grid min-w-0 gap-1 self-start text-sm font-semibold">تعقيد كلمة المرور
            <select className={input} value={policy.complexity} onChange={event => {
              setStatus('');
              const complexity = event.target.value as AccountSecurityPolicy['complexity'];
              setPolicy({ ...policy, complexity, requiredClasses: complexity === 'custom' ? passwordCharacterClasses(policy) : undefined });
            }}>
              <option value="length">الطول فقط</option>
              <option value="letters-and-digits">حروف وأرقام</option>
              <option value="letters-digits-symbol">حروف وأرقام ورمز خاص</option>
              <option value="custom">متطلبات مخصصة</option>
            </select>
          </label>
          {policy.complexity === 'custom' && <fieldset className="grid min-w-0 gap-x-4 rounded-lg border border-slate-200 p-3 sm:col-span-2 sm:grid-cols-2">
            <legend className="px-1 text-sm font-semibold text-slate-800">أنواع المحارف المطلوبة</legend>
            {PASSWORD_CHARACTER_RULES.map(({ id, name }) => <label key={id} className="flex min-h-11 items-center gap-2 text-sm text-slate-800">
              <input type="checkbox" checked={policy.requiredClasses?.includes(id) === true} className="size-4 accent-blue-700"
                onChange={event => {
                  const selected = new Set(policy.requiredClasses);
                  if (event.target.checked) selected.add(id);
                  else selected.delete(id);
                  setStatus('');
                  setPolicy({ ...policy, requiredClasses: PASSWORD_CHARACTER_RULES.map(rule => rule.id).filter(key => selected.has(key)) });
                }} />
              {name}
            </label>)}
            <p className="text-xs text-slate-600 sm:col-span-2">{customIncomplete ? 'حدّد نوعًا واحدًا على الأقل، أو اختر «الطول فقط».' :
              'الحروف العربية تحقق شرط «حرف بأي لغة». الحروف الكبيرة والصغيرة تتطلب لغة تميّز بين الحالتين.'}</p>
          </fieldset>}
        </fieldset>
        <div className="flex flex-wrap gap-2">
          <button type="submit" className={primary} disabled={!dirty || working || customIncomplete}>{working ? 'جارٍ الحفظ…' : 'حفظ السياسة'}</button>
          <button type="button" className={quiet} disabled={working} onClick={() => void close()}>{dirty ? 'إلغاء' : 'تم'}</button>
        </div>
      </form> : !error && <p role="status" className="text-sm">جارٍ تحميل السياسة…</p>}
      {status && <p role="status" className="rounded-lg bg-emerald-50 p-2 text-sm text-emerald-800">{status}</p>}
      {error && <p role="alert" className="rounded-lg bg-rose-50 p-2 text-sm text-rose-800">{error}</p>}
      {!policy && error && <button type="button" className={quiet} onClick={() => setReload(n => n + 1)}>إعادة المحاولة</button>}
    </div>
  </Modal>;
}
