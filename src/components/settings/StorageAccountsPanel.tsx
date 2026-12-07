import { useState } from 'react';
import { ExternalLink, Pencil } from 'lucide-react';
import { notify } from '../../services/notify';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { dropboxAuthorizationUrl, validDropboxAppKey, validDropboxTeamMemberId, type DropboxAccountMode } from '../../shared/dropboxAuthorization';
import { dropboxAccountModes, NativeDropboxOptions, type DropboxMembersPage } from './NativeDropboxOptions';

export interface StorageAccountOption {
  remote: string;
  provider: import('../../shared/storage').StorageDestinationProvider;
  native?: boolean;
  label?: string;
  accountName?: string;
  folderId?: string;
  dropboxMode?: DropboxAccountMode;
  dropboxMemberId?: string;
  dropboxTeamSpace?: boolean;
}

const fields = { provider: 'gdrive', label: '', clientId: '', clientSecret: '', refreshToken: '', folderId: '', dropboxMemberId: '', dropboxCode: '' } as const;
type Draft = { [K in keyof typeof fields]: string } & { dropboxMode: DropboxAccountMode };
const path = '/api/v1/storage/destinations/configuration/accounts';
const control = 'w-full min-w-0 min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-900';

export function StorageAccountsPanel({ accounts, onChanged }: { accounts: StorageAccountOption[]; onChanged: () => Promise<void> }) {
  const [draft, setDraft] = useState<Draft>();
  const [editing, setEditing] = useState('');
  const [busy, setBusy] = useState(false);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [members, setMembers] = useState<DropboxMembersPage>();
  const [method, setMethod] = useState<'token' | 'code'>('token');
  const [feedback, setFeedback] = useState<{ good: boolean; text: string }>();
  const native = accounts.filter(account => account.native);
  const activeAccount = native.find(account => account.remote === editing);
  const blocked = busy || loadingMembers;
  const dropbox = draft?.provider === 'dropbox';
  const canLoadMembers = !!(dropbox && method === 'token' && (editing || (draft.clientSecret && draft.refreshToken && validDropboxAppKey(draft.clientId))));
  function show(account?: StorageAccountOption) {
    setEditing(account?.remote || '');
    setFeedback(undefined);
    setMembers(undefined);
    setMethod('token');
    setDraft({
      ...fields, provider: account?.provider ?? fields.provider, label: account?.label ?? fields.label,
      dropboxMode: account?.dropboxMode ?? 'automatic', dropboxMemberId: account?.dropboxMemberId ?? '',
    });
  }
  async function loadMembers(cursor?: string) {
    if (!draft || blocked || !canLoadMembers) return;
    setFeedback(undefined);
    setLoadingMembers(true);
    try {
      const result = await apiFetch<{ data: DropboxMembersPage }>(path + '/dropbox/members', {
        method: 'POST', signal: AbortSignal.timeout(15_000),
        json: { remote: editing || undefined, clientId: draft.clientId.trim(), clientSecret: draft.clientSecret.trim(), refreshToken: draft.refreshToken.trim(), cursor },
      });
      setMembers(previous => ({
        cursor: result.data.cursor,
        members: cursor && previous ? [...previous.members, ...result.data.members.filter(member => !previous.members.some(item => item.id === member.id))] : result.data.members,
      }));
    } catch (error) {
      setFeedback({ good: false, text: error instanceof Error && error.name !== 'TimeoutError' ? error.message : 'تعذر عرض أعضاء الفريق. أعد المحاولة.' });
    } finally { setLoadingMembers(false); }
  }
  async function save() {
    if (!draft || blocked) return;
    if (dropbox && draft.dropboxMode === 'member' && !validDropboxTeamMemberId(draft.dropboxMemberId)) {
      setFeedback({ good: false, text: 'اختر عضو الفريق أو أدخل معرّفه بصيغة dbmid:.' });
      return;
    }
    setBusy(true);
    setFeedback(undefined);
    try {
      await apiFetch(editing ? path + '/' + encodeURIComponent(editing) : path, {
        method: editing ? 'PUT' : 'POST',
        json: { ...draft, refreshToken: dropbox && method === 'code' ? '' : draft.refreshToken, dropboxCode: dropbox && method === 'code' ? draft.dropboxCode : '' },
        signal: AbortSignal.timeout(27_000),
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
    if (blocked || !await confirmDialog({ title: 'فصل حساب التخزين', message: 'يُزال اعتماد الحساب من مدار بعد فصل جميع وجهاته. تبقى الملفات في خدمة التخزين.', confirmLabel: 'فصل الحساب' })) return;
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
      <button className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white disabled:opacity-50" type="button" disabled={blocked} onClick={() => show()}>إضافة حساب تخزين</button>
    </div>
    {native.length > 0 && <ul className="divide-y divide-slate-200">
      {native.map(account => <li key={account.remote} className="flex flex-wrap items-center justify-between gap-2 py-2 text-sm">
        <div className="min-w-0 wrap-anywhere"><strong>{account.label}</strong><p>{account.provider === 'gdrive' ? 'Google Drive' : 'Dropbox'} · <bdi>{account.accountName}</bdi></p>
          {account.provider === 'dropbox' && account.dropboxMode && <p className="text-xs text-slate-600">
            {dropboxAccountModes[account.dropboxMode]}{account.dropboxTeamSpace && account.dropboxMode !== 'team-space' ? ' · مساحة الفريق' : ''}
          </p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={blocked} className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 font-semibold hover:bg-slate-50" onClick={() => show(account)}><Pencil size={16} aria-hidden="true" />تعديل الحساب</button>
          <button type="button" disabled={blocked} className="min-h-11 rounded-lg border border-slate-300 px-2" onClick={() => void remove(account)}>فصل الحساب</button>
        </div>
      </li>)}
    </ul>}
    {draft && <form className="grid gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2" onSubmit={event => { event.preventDefault(); void save(); }}>
      {activeAccount && <div className="sm:col-span-2">
        <h4 className="font-bold">تعديل «{activeAccount.label}»</h4>
        <p className="mt-1 text-sm text-slate-700">اترك بيانات الربط فارغة للاحتفاظ بالقيم المحفوظة. لتجديد الربط، أدخل القيم التي تغيّرت.</p>
      </div>}
      <label className="grid gap-1 text-sm">الخدمة
        <select className={control} value={draft.provider} disabled={blocked || !!editing} onChange={event => {
          setDraft({ ...fields, provider: event.target.value, label: draft.label, dropboxMode: 'automatic' });
          setMembers(undefined);
          setMethod('token');
          setFeedback(undefined);
        }}>
          <option value="gdrive">Google Drive</option><option value="dropbox">Dropbox</option>
        </select>
      </label>
      <label className="grid gap-1 text-sm">اسم الحساب في مدار
        <input className={control} value={draft.label} required maxLength={100} disabled={blocked} dir="auto"
          onChange={event => setDraft({ ...draft, label: event.target.value })} />
      </label>
      {dropbox && <>
        <NativeDropboxOptions mode={draft.dropboxMode} memberId={draft.dropboxMemberId} busy={blocked}
          loading={loadingMembers} members={members} directoryAvailable={canLoadMembers}
          onModeChange={dropboxMode => { setDraft({ ...draft, dropboxMode }); setFeedback(undefined); }}
          onMemberChange={dropboxMemberId => { setDraft({ ...draft, dropboxMemberId }); setFeedback(undefined); }}
          onLoadMembers={cursor => void loadMembers(cursor)} />
        <label className="grid max-w-lg gap-1 text-sm sm:col-span-2">طريقة التفويض
          <select className={control} value={method} disabled={blocked} onChange={event => {
            setMethod(event.target.value as 'token' | 'code');
            setFeedback(undefined);
          }}>
            <option value="token">لديّ رمز تجديد (Refresh token)</option>
            <option value="code">طلب رمز موافقة من Dropbox</option>
          </select>
        </label>
      </>}
      {([
        ['clientId', dropbox ? 'مفتاح تطبيق Dropbox (App key)' : 'OAuth Client ID', 'text', dropbox ? 40 : 300],
        ['clientSecret', 'سر التطبيق', 'password', 400],
        dropbox && method === 'code'
          ? (['dropboxCode', 'رمز الموافقة من Dropbox', 'password', 400] as const)
          : (['refreshToken', dropbox ? 'رمز التجديد (Refresh token)' : 'Refresh Token', 'password', 4096] as const),
      ] as const).map(([key, label, type, maxLength]) => <label key={key} className="grid gap-1 text-sm">{label}
        <input className={control} type={type} required={!editing || key === 'dropboxCode'} maxLength={maxLength} autoComplete="off" spellCheck={false}
          disabled={blocked} dir="ltr" value={draft[key]} onChange={event => {
            setDraft({ ...draft, [key]: event.target.value });
            setMembers(undefined);
            setFeedback(undefined);
          }} />
      </label>)}
      {dropbox && method === 'code' && <div className="self-end text-sm">
        {validDropboxAppKey(draft.clientId.trim()) ? <a className="inline-flex min-h-11 items-center gap-2 text-blue-700 underline"
          href={dropboxAuthorizationUrl(draft.clientId.trim())} target="_blank" rel="noopener noreferrer">
          <ExternalLink size={16} aria-hidden /> فتح صفحة الموافقة في Dropbox
        </a> : <p className="text-slate-600">أدخل مفتاح التطبيق لإظهار رابط صفحة الموافقة.</p>}
      </div>}
      {draft.provider === 'gdrive' && <label className="grid gap-1 text-sm">{editing ? 'مجلد Drive المرتبط' : 'معرّف مجلد Drive (اختياري)'}
        <input className={control} dir="ltr" maxLength={200} disabled={blocked} readOnly={!!editing} value={activeAccount?.folderId ?? draft.folderId}
          onChange={event => setDraft({ ...draft, folderId: event.target.value })} />
        <span className="text-xs text-slate-600">{editing ? 'أنشئ حساب تخزين آخر لتعيين جذر مختلف.' : 'اترك الحقل فارغًا لاستخدام جذر حسابك. استخدم معرّف المجلد لمساحة Drive المشتركة.'}</span>
      </label>}
      <div className="flex flex-wrap gap-2 sm:col-span-2">
        <button className="min-h-11 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white disabled:opacity-50" disabled={blocked} type="submit">{busy ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديلات' : 'فحص وحفظ الحساب'}</button>
        <button type="button" className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm" disabled={blocked} onClick={() => setDraft(undefined)}>إلغاء</button>
      </div>
    </form>}
    {feedback && <p className={feedback.good ? 'text-sm text-emerald-800' : 'text-sm text-rose-800'} role={feedback.good ? 'status' : 'alert'}>{feedback.text}</p>}
  </section>;
}
