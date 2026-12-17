import { useRef, useState } from 'react';
import { confirmDialog } from '../../services/dialogs';
import { ApiError, apiFetch } from '../../services/http';

const path = '/api/v1/admin/sources/x-settings';
const docs = 'https://docs.x.com/fundamentals/authentication/oauth-2-0/application-only';
const field = 'min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3 text-sm';
const button = 'min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold disabled:opacity-50';

interface Settings {
  source: 'saved' | 'environment' | 'not-configured';
  canSave: boolean;
  revision: string | null;
}
interface Sample { title: string; itemCount: number }
type Result<T> = { data: T };

export function XSourceSettings() {
  const secret = useRef<HTMLInputElement>(null);
  const locked = useRef(false);
  const [settings, setSettings] = useState<Settings>();
  const [entered, setEntered] = useState(false);
  const [profile, setProfile] = useState('');
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');

  const execute = async (operation: () => Promise<void>) => {
    if (locked.current) return;
    locked.current = true;
    setBusy(true);
    setFailure('');
    setStatus('');
    try { await operation(); }
    catch (error) { setFailure(error instanceof ApiError ? error.message : 'تعذّر تنفيذ طلب ربط X. حاول لاحقًا.'); }
    finally { locked.current = false; setBusy(false); }
  };

  const load = () => execute(async () => {
    setSettings((await apiFetch<Result<Settings>>(path, { cache: 'no-store' })).data);
  });
  const write = (remove = false) => execute(async () => {
    if (!settings?.canSave) return;
    const token = remove ? null : secret.current?.value.trim();
    if (!remove && !token) return;
    const result = await apiFetch<Result<Settings>>(path, { method: 'PUT', json: { token, expectedRevision: settings.revision } });
    setSettings(result.data);
    if (secret.current) secret.current.value = '';
    setEntered(false);
    setStatus(remove ? 'أُزيل رمز X المحفوظ في مدار.' : 'حُفظ رمز X دون إظهاره. اختبر حسابًا عامًا للتأكد من الوصول.');
  });
  const test = () => execute(async () => {
    const { data } = await apiFetch<Result<Sample>>(path + '/test', { method: 'POST', json: { url: profile.trim() } });
    setStatus('نجح الاتصال بالحساب ' + data.title + '؛ عدد المنشورات في نتيجة الاختبار: ' + data.itemCount + '. لم تُحفظ في المصادر.');
  });

  return <details id="x-source-settings" className="space-y-3 rounded-xl border border-slate-200 bg-white p-4" onToggle={event => {
    if (event.currentTarget.open && !settings && !locked.current) void load();
    else if (!event.currentTarget.open && secret.current) { secret.current.value = ''; setEntered(false); }
  }}>
    <summary className="min-h-11 cursor-pointer font-bold text-slate-900">ربط X للمصادر</summary>
    <div className="space-y-3 text-sm text-slate-700">
      <ol className="list-decimal space-y-1 ps-5">
        <li>أنشئ تطبيقًا في <a href="https://developer.x.com/" target="_blank" rel="noreferrer" className="text-blue-800 underline">لوحة مطوري X</a> وانسخ رمز Bearer الخاص بالتطبيق، لا كلمة مرور حسابك.</li>
        <li>تحقّق من أن التطبيق يملك وصول القراءة للحسابات العامة والمنشورات، ومن رصيد استخدام API. الاختبار والجلب الآلي قد يستهلكان الرصيد.</li>
        <li>احفظ الرمز هنا، اختبر رابطًا عامًا، ثم أضف الحساب من إعدادات المصدر. الحفظ وحده لا يُضيف مصادر أو يفعّلها.</li>
      </ol>
      <a href={docs} target="_blank" rel="noreferrer" className="inline-flex min-h-11 items-center text-blue-800 underline">دليل رمز التطبيق في X</a>
      {busy && <p role="status">جارٍ التحقق…</p>}
      {status && <p role="status" className="text-emerald-800">{status}</p>}
      {failure && <p role="alert" className="text-rose-800">{failure}</p>}
      {settings && <>
        <p>الحالة: {settings.source === 'saved' ? 'رمز محفوظ في مدار' : settings.source === 'environment' ? 'يُستخدم رمز إعداد الخادم' : 'لم يُحفظ رمز بعد'}. لا يُعرض الرمز بعد حفظه.</p>
        {!settings.canSave && <p className="text-amber-900">تفعيل تشفير أسرار مدار مرة واحدة على الخادم مطلوب للسماح بالحفظ هنا.</p>}
        <label className="grid gap-1 font-semibold">رمز Bearer لتطبيق X
          <input ref={secret} disabled={busy || !settings.canSave} className={field} type="password" autoComplete="new-password" dir="ltr"
            spellCheck={false} maxLength={2048} onChange={event => setEntered(!!event.target.value.trim())} />
        </label>
        <div className="flex flex-wrap gap-2">
          <button type="button" className={button + ' bg-blue-700 text-white'} disabled={busy || !settings.canSave || !entered}
            onClick={() => void write()}>حفظ رمز X</button>
          {settings.source === 'saved' && <button type="button" className={button} disabled={busy || !settings.canSave} onClick={async () => {
            if (await confirmDialog({ title: 'إزالة رمز X المحفوظ؟', message: 'سيعود مدار إلى رمز إعداد الخادم إن وُجد. لا تُحذف مواد المصادر المحفوظة.', confirmLabel: 'إزالة الرمز' }))
              await write(true);
          }}>إزالة رمز X المحفوظ</button>}
          <button type="button" className={button} disabled={busy} onClick={() => void load()}>تحديث الحالة</button>
        </div>
        <label className="grid gap-1 font-semibold">رابط حساب X عام للاختبار
          <input className={field} dir="ltr" value={profile} onChange={event => setProfile(event.target.value)}
            type="url" placeholder="https://x.com/account" maxLength={250} disabled={busy || settings.source === 'not-configured'} />
        </label>
        <button type="button" className={button} disabled={busy || !profile.trim() || settings.source === 'not-configured'}
          onClick={() => void test()}>اختبار اتصال X</button>
      </>}
      {!settings && !busy && failure && <button type="button" className={button} onClick={() => void load()}>إعادة المحاولة</button>}
    </div>
  </details>;
}
