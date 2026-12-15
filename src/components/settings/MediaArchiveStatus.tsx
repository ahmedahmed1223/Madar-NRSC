import { useState, type FormEvent } from 'react';
import { Archive, Copy, RefreshCcw, Save } from 'lucide-react';
import { FormSaveBar } from '../common/FormSaveBar';
import { useSettingsFormGuard } from '../../hooks/useSettingsFormGuard';
import { ApiError, apiFetch } from '../../services/http';
import { notify } from '../../services/notify';
import { appLocale, zoneOptions } from '../../shared/dateFormat';

const base = '/api/v1/media-archive';
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white p-2.5 text-sm text-slate-900 focus-visible:ring-2 focus-visible:ring-blue-600';
const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 disabled:opacity-60';

const messages = {
  ready: 'نجح الاتصال. MediaDB يمنح حسابك الوصول إلى الأرشيف.',
  missing: 'أدخل عنوان MediaDB ومفتاح التوقيع واحفظ إعداد الربط.',
  invalid: 'تعذّر اعتماد التوقيع. تأكد من تسجيل المفتاح العام المقابل في MediaDB.',
  denied: 'يستجيب MediaDB. اربط حسابك في مدار بحساب مخوّل ومصادر محددة في MediaDB.',
  unavailable: 'تعذّر الوصول إلى MediaDB. تحقق من الخدمة والشبكة الداخلية ثم أعد الفحص.',
};
const saveErrors: Record<string, string> = {
  ARCHIVE_ORIGIN_NOT_ALLOWED: 'اختر عنوان MediaDB معتمدًا. إضافة عنوان داخلي آخر تتطلب موافقة مسؤول الخادم.',
  ARCHIVE_KEY_INVALID: 'أدخل مفتاح RSA خاصًا صالحًا بطول 2048 بت على الأقل. يلزم مفتاح عند تحديد عنوان مختلف.',
  ARCHIVE_ENCRYPTION_REQUIRED: 'يلزم ضبط مفتاح تشفير أسرار مدار قبل حفظ مفتاح الربط.',
};
type Status = keyof typeof messages;
interface CheckResult { state: Status; checkedAt: string | null; lastSuccessAt: string | null }
const formatObservation = (iso: string) => new Date(iso).toLocaleString(appLocale(), {
  ...zoneOptions(), year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit',
});
interface ArchiveSettings {
  origin: string;
  hasKey: boolean;
  source: 'database' | 'server' | 'none';
  publicKey?: string;
  allowedOrigins: string[];
  canSave: boolean;
}

export function MediaArchiveStatus() {
  const [settings, setSettings] = useState<ArchiveSettings>();
  const [origin, setOrigin] = useState('');
  const [privateKey, setPrivateKey] = useState('');
  const [status, setStatus] = useState<CheckResult>();
  const [pending, setPending] = useState<'load' | 'save' | 'test'>();
  const [loadFailed, setLoadFailed] = useState(false);
  const [saveError, setSaveError] = useState('');

  async function load() {
    setPending('load');
    setLoadFailed(false);
    try {
      const current = await apiFetch<ArchiveSettings>(base + '/settings');
      setSettings(current);
      setOrigin(current.origin || current.allowedOrigins[0] || '');
    } catch { setLoadFailed(true); }
    finally { setPending(undefined); }
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending('save'); setSaveError(''); setStatus(undefined);
    try {
      const saved = await apiFetch<ArchiveSettings>(base + '/settings', {
        method: 'PUT', json: { origin: origin.trim(), ...(privateKey.trim() ? { privateKey } : {}) },
      });
      setSettings(saved); setOrigin(saved.origin); setPrivateKey('');
      notify({ type: 'success', message: 'حُفظ إعداد ربط الأرشيف.' });
    } catch (error) {
      const message = (error instanceof ApiError && saveErrors[error.code ?? '']) || 'تعذّر حفظ إعداد ربط الأرشيف. أعد المحاولة.';
      setSaveError(message);
      notify({ type: 'error', message });
    } finally { setPending(undefined); }
  }

  async function check() {
    setPending('test');
    try { setStatus(await apiFetch<CheckResult>(base + '/status?details=1')); }
    catch { setStatus({ state: 'unavailable', checkedAt: null, lastSuccessAt: null }); }
    finally { setPending(undefined); }
  }

  const savedOrigin = settings?.origin || settings?.allowedOrigins[0] || '';
  const changed = !!settings && (origin.trim() !== savedOrigin || !!privateKey.trim());
  useSettingsFormGuard(changed, pending === 'save');
  return <details className="rounded-xl border border-slate-200 bg-white p-3 sm:p-4"
    onToggle={event => { if (event.currentTarget.open && !settings && !pending) void load(); }}>
    <summary className="min-h-11 cursor-pointer list-none rounded-lg px-1 py-2 font-bold focus-visible:outline-2 focus-visible:outline-blue-600">
      <span className="inline-flex items-center gap-2"><Archive size={18} className="text-blue-700" aria-hidden="true" />ربط أرشيف MediaDB</span>
    </summary>
    {pending === 'load' && <p role="status" className="text-sm text-slate-700">جارٍ تحميل إعداد الربط…</p>}
    {loadFailed && <div className="flex flex-wrap items-center gap-2">
      <p role="alert" className="text-sm text-rose-800">تعذّر تحميل إعداد الربط.</p>
      <button type="button" className={secondary} onClick={() => void load()}>إعادة المحاولة</button>
    </div>}
    {settings && <div className="space-y-4">
      <p className="text-sm text-slate-700">يشمل فحص الاتصال حسابك وحده. يحتاج كل موظف إلى إذن «استعراض مكتبة الوسائط» في مدار وربط معرّفه بحساب نشط في مَشهد (MediaDB) مع صلاحية القراءة والمصادر المسموح بها.</p>
      {!settings.canSave && <p role="status" className="rounded-lg bg-amber-50 px-3 py-2 text-sm text-amber-900">يتطلب الحفظ تفعيل مفتاح تشفير أسرار الخادم STORED_SECRETS_KEY.</p>}
      <form onSubmit={save} className="space-y-3">
        <label className="grid gap-1 text-sm font-semibold text-slate-800">
          عنوان MediaDB
          <select value={origin} onChange={event => setOrigin(event.target.value)} disabled={!settings.canSave || !!pending}
            className={input + ' text-start'} dir="ltr" required>
            <option value="">اختر عنوانًا معتمدًا</option>
            {settings.allowedOrigins.map(value => <option key={value} value={value}>{value}</option>)}
          </select>
        </label>
        <label className="grid gap-1 text-sm font-semibold text-slate-800">
          مفتاح التوقيع الخاص (PEM)
          <textarea value={privateKey} onChange={event => setPrivateKey(event.target.value)} dir="ltr" autoComplete="off" spellCheck={false}
            rows={4} maxLength={8192} disabled={!settings.canSave || !!pending} required={!settings.hasKey || origin !== settings.origin}
            placeholder={settings.hasKey && origin === settings.origin ? 'مفتاح محفوظ — اترك الحقل فارغًا للاحتفاظ به.' : '-----BEGIN PRIVATE KEY-----'}
            className={input + ' resize-y font-mono'} />
        </label>
        {saveError && <p role="alert" className="text-sm text-rose-800">{saveError}</p>}
        <FormSaveBar docked={false} saving={pending === 'save'} status={changed ? 'تعديلات بانتظار الحفظ' : undefined}>
          <button type="submit" disabled={!changed || !settings.canSave || !!pending}
            className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg bg-blue-700 px-3 text-sm font-semibold text-white hover:bg-blue-800 disabled:opacity-60">
            <Save size={16} aria-hidden="true" />{pending === 'save' ? 'جارٍ حفظ الربط…' : 'حفظ إعداد الربط'}
          </button>
          <button type="button" disabled={!changed || !!pending} className={secondary}
            onClick={() => { setOrigin(savedOrigin); setPrivateKey(''); setSaveError(''); }}>إلغاء التغييرات</button>
          <button type="button" disabled={!!pending} onClick={() => void check()} className={secondary}>
            <RefreshCcw size={16} aria-hidden="true" />{pending === 'test' ? 'جارٍ فحص الأرشيف…' : 'فحص ربط الأرشيف'}
          </button>
        </FormSaveBar>
      </form>
      {status && <div role="status" className={'space-y-1 rounded-lg p-2 text-sm ' + (status.state === 'ready' ? 'bg-emerald-50 text-emerald-900' : 'bg-amber-50 text-amber-900')}>
        <p>{changed && settings.origin ? 'نتيجة فحص الإعداد المحفوظ. ' : ''}{messages[status.state]}</p>
        {status.checkedAt && <p className="text-xs">{pending === 'test' ? 'الفحص السابق: ' : 'وقت الفحص: '}
          <time dateTime={status.checkedAt}>{formatObservation(status.checkedAt)}</time>
        </p>}
        {status.state !== 'ready' && status.lastSuccessAt && <>
          <p className="text-xs">آخر فحص ناجح لهذا الحساب والربط خلال 24 ساعة: <time dateTime={status.lastSuccessAt}>{formatObservation(status.lastSuccessAt)}</time></p>
          <p className="text-xs">هذه نتيجة مؤقتة، وليست سجلًا دائمًا. قد لا تظهر بعد إعادة التشغيل أو على نسخة أخرى من الخادم.</p>
        </>}
      </div>}
      {settings.publicKey && <details className="border-t border-slate-200 pt-2">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-slate-800">المفتاح العام لإعداده في MediaDB</summary>
        <label className="grid gap-1 text-sm font-semibold text-slate-800">
          المفتاح العام
          <textarea readOnly rows={4} value={settings.publicKey} dir="ltr" className={input + ' font-mono'} />
        </label>
        <button type="button" className={secondary + ' mt-2'} onClick={async () => {
          try {
            await navigator.clipboard.writeText(settings.publicKey ?? '');
            notify({ type: 'success', message: 'نُسخ المفتاح العام.' });
          } catch { notify({ type: 'error', message: 'حدّد نص المفتاح العام وانسخه.' }); }
        }}><Copy size={16} aria-hidden="true" />نسخ المفتاح العام</button>
      </details>}
    </div>}
  </details>;
}
