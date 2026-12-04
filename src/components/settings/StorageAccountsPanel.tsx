import { useState } from 'react';
import { Pencil } from 'lucide-react';
import { notify } from '../../services/notify';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';

export interface StorageAccountOption {
  remote: string;
  provider: 'gdrive' | 'dropbox' | 'smb';
  native?: boolean;
  label?: string;
  accountName?: string;
  folderId?: string;
}

const fields = { provider: 'gdrive', label: '', clientId: '', clientSecret: '', refreshToken: '', folderId: '' } as const;
type Draft = { [K in keyof typeof fields]: string };
const path = '/api/v1/storage/destinations/configuration/accounts';
const control = 'w-full min-h-11 rounded-md border border-slate-300 bg-white px-3 text-sm';

export function StorageAccountsPanel({ accounts, onChanged }: { accounts: StorageAccountOption[]; onChanged: () => Promise<void> }) {
  const [draft, setDraft] = useState<Draft>();
  const [editing, setEditing] = useState('');
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ good: boolean; text: string }>();
  const native = accounts.filter(account => account.native);
  const activeAccount = native.find(account => account.remote === editing);
  function show(account?: StorageAccountOption) {
    setEditing(account?.remote || '');
    setFeedback(undefined);
    setDraft(account ? { ...fields, provider: account.provider, label: account.label || '' } : { ...fields });
  }
  async function save() {
    if (!draft || busy) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      await apiFetch(editing ? path + '/' + encodeURIComponent(editing) : path, {
        method: editing ? 'PUT' : 'POST', json: draft,
      });
      setDraft(undefined);
      const message = editing ? 'حُفظ تعديل الحساب وبقيت وجهاته مرتبطة به.' : 'تحقّق مدار من الحساب وحفظ بيانات الربط. يمكنك اختياره عند إضافة وجهة.';
      const refreshed = await onChanged().then(() => true, () => false);
      const result = refreshed ? message : message + ' تعذّر تحديث القائمة. اضغط «تحديث الحسابات».';
      setFeedback({ good: refreshed, text: result });
      notify({ type: refreshed ? 'success' : 'error', message: result });
    } catch (error) {
      const message = error instanceof Error ? error.message : 'تعذر حفظ الحساب';
      setFeedback({ good: false, text: message });
      notify({ type: 'error', message });
    } finally { setBusy(false); }
  }
  async function remove(account: StorageAccountOption) {
    if (busy || !await confirmDialog({ title: 'فصل حساب التخزين', message: 'يُزال اعتماد الحساب من مدار بعد فصل جميع وجهاته. تبقى الملفات في خدمة التخزين.', confirmLabel: 'فصل الحساب' })) return;
    setBusy(true);
    setFeedback(undefined);
    try {
      await apiFetch(path + '/' + encodeURIComponent(account.remote), { method: 'DELETE' });
      if (editing === account.remote) setDraft(undefined);
      await onChanged();
      setFeedback({ good: true, text: 'فُصل الحساب.' });
    } catch (error) {
      setFeedback({ good: false, text: error instanceof Error ? error.message : 'تعذر فصل الحساب' });
    } finally { setBusy(false); }
  }
  return <section className="space-y-3 rounded-lg border border-slate-200 p-3" aria-labelledby="native-storage-accounts">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 id="native-storage-accounts" className="font-bold">حسابات Drive وDropbox</h3>
      <button className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white" type="button" disabled={busy} onClick={() => show()}>إضافة حساب تخزين</button>
    </div>
    {native.length > 0 && <ul className="divide-y divide-slate-200">
      {native.map(account => <li key={account.remote} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <div className="min-w-0 break-words"><strong>{account.label}</strong><p>{account.provider === 'gdrive' ? 'Google Drive' : 'Dropbox'} · {account.accountName}</p></div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={busy} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-semibold hover:bg-slate-50" onClick={() => show(account)}><Pencil size={16} aria-hidden="true" />تعديل الحساب</button>
          <button type="button" disabled={busy} className="min-h-11 rounded border px-2" onClick={() => void remove(account)}>فصل الحساب</button>
        </div>
      </li>)}
    </ul>}
    {draft && <form className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); void save(); }}>
      {activeAccount && <div className="sm:col-span-2">
        <h4 className="font-bold">تعديل «{activeAccount.label}»</h4>
        <p className="mt-1 text-sm text-slate-700">اترك بيانات الربط فارغة للاحتفاظ بالقيم المحفوظة. لتجديد الربط، أدخل القيم التي تغيّرت.</p>
      </div>}
      <label className="grid gap-1 text-sm">الخدمة
        <select className={control} value={draft.provider} disabled={busy || !!editing} onChange={event => setDraft({ ...draft, provider: event.target.value })}>
          <option value="gdrive">Google Drive</option><option value="dropbox">Dropbox</option>
        </select>
      </label>
      {([
        ['label', 'اسم الحساب في مدار', 'text', 100],
        ['clientId', draft.provider === 'gdrive' ? 'OAuth Client ID' : 'Dropbox App key', 'text', 300],
        ['clientSecret', 'سر التطبيق', 'password', 400],
        ['refreshToken', 'Refresh Token', 'password', 4096],
      ] as const).map(([key, label, type, maxLength]) => <label key={key} className="grid gap-1 text-sm">{label}
        <input className={control} type={type} required={!editing || key === 'label'} maxLength={maxLength} autoComplete="off" disabled={busy}
          dir={key === 'label' ? 'auto' : 'ltr'} value={draft[key]} onChange={event => setDraft({ ...draft, [key]: event.target.value })} />
      </label>)}
      {draft.provider === 'gdrive' && <label className="grid gap-1 text-sm">{editing ? 'مجلد Drive المرتبط' : 'معرّف مجلد Drive (اختياري)'}
        <input className={control} dir="ltr" maxLength={200} disabled={busy} readOnly={!!editing} value={activeAccount?.folderId ?? draft.folderId}
          onChange={event => setDraft({ ...draft, folderId: event.target.value })} />
        <span className="text-xs text-slate-600">{editing ? 'أنشئ حساب تخزين آخر لتعيين جذر مختلف.' : 'اترك الحقل فارغًا لاستخدام جذر حسابك. استخدم معرّف المجلد لمساحة Drive المشتركة.'}</span>
      </label>}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white" disabled={busy} type="submit">{busy ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديلات' : 'فحص وحفظ الحساب'}</button>
        <button type="button" className="min-h-11 rounded border px-3 text-sm" disabled={busy} onClick={() => setDraft(undefined)}>إلغاء</button>
      </div>
    </form>}
    {feedback && <p className={feedback.good ? 'text-sm text-emerald-800' : 'text-sm text-rose-800'} role={feedback.good ? 'status' : 'alert'}>{feedback.text}</p>}
  </section>;
}
