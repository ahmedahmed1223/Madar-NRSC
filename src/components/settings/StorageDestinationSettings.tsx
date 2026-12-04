import { StorageAccountsPanel, type StorageAccountOption } from './StorageAccountsPanel';
import { useEffect, useState, type Ref } from 'react';
import { FolderTree, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { ALL_STORAGE_STATIONS, type StorageDestinationScope } from '../../shared/storage';

const endpoint = '/api/v1/storage/destinations/configuration';
const providers = { gdrive: 'Google Drive', dropbox: 'Dropbox', smb: 'SMB' };
type Provider = keyof typeof providers;
interface Connection { remote: string; provider: Provider }
interface Station { id: string; name: string }
interface Destination extends Connection, StorageDestinationScope { id: string; label: string; root: string; writable?: boolean; managed: boolean }
interface Configuration {
  accounts: StorageAccountOption[];
  accountsError?: string;
  stations: Station[];
  allStations?: boolean;
  exclusionStations?: Station[];
  roles?: Station[];
  destinations: Destination[];
}

const input = 'min-h-11 min-w-0 w-full rounded-lg border border-slate-300 bg-white px-3 text-slate-900';
const secondary = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold hover:bg-slate-50 disabled:opacity-50';

export function StorageDestinationSettings({ panelRef }: { panelRef?: Ref<HTMLDetailsElement> }) {
  const [open, setOpen] = useState(false);
  return <details ref={panelRef} className="mb-5 rounded-xl border border-slate-200 bg-white" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer rounded-xl px-4 py-3 font-bold">
      <FolderTree size={17} aria-hidden className="mx-2 inline-block" /> حسابات التخزين والوجهات المتصلة
    </summary>
    {open && <DestinationForm />}
  </details>;
}

function DestinationForm() {
  const [data, setData] = useState<Configuration>();
  const [busy, setBusy] = useState('');
  const [message, setMessage] = useState<{ text: string; error?: boolean }>();
  const [draft, setDraft] = useState({
    label: '', remote: '', root: '', stationId: '', writable: false, excludedStationIds: [] as string[], excludedRoleIds: [] as string[],
  });
  const shared = draft.stationId === ALL_STORAGE_STATIONS;
  function toggleException(field: 'excludedStationIds' | 'excludedRoleIds', id: string, checked: boolean) {
    setDraft(previous => ({ ...previous, [field]: checked ? [...previous[field], id] : previous[field].filter(value => value !== id) }));
  }
  const stationOptions = data?.exclusionStations ?? data?.stations ?? [];
  const roleOptions = data?.roles ?? [];
  const exceptionCount = draft.excludedStationIds.length + draft.excludedRoleIds.length;
  const payload = {
    label: draft.label, remote: draft.remote, root: draft.root, stationId: draft.stationId, writable: draft.writable,
    ...(shared && { excludedStationIds: draft.excludedStationIds, excludedRoleIds: draft.excludedRoleIds }),
  };
  const provider = data?.accounts.find(account => account.remote === draft.remote)?.provider;
  const valid = !!(draft.label.trim() && provider && draft.stationId && (provider !== 'smb' || draft.root.trim()) && (!shared || draft.excludedStationIds.length < stationOptions.length));

  const refresh = async (signal?: AbortSignal) => {
    const response = await apiFetch<{ data: Configuration }>(endpoint, { signal });
    setData(response.data);
  };

  useEffect(() => {
    const controller = new AbortController();
    refresh(controller.signal).catch(error => {
      if (!controller.signal.aborted) setMessage({ text: error.message, error: true });
    });
    return () => controller.abort();
  }, []);

  async function action(key: string, work: () => Promise<void>) {
    if (busy) return;
    setBusy(key);
    setMessage(undefined);
    try { await work(); }
    catch (error) { setMessage({ error: true, text: error instanceof Error ? error.message : 'تعذر إتمام العملية' }); }
    finally { setBusy(''); }
  }

  return <div className="space-y-4 border-t border-slate-200 p-4">
    <p className="max-w-3xl text-sm text-slate-700">
      أضف حساب تخزين، ثم اربط مجلدًا بمحطة واحدة أو بكل المحطات. تظهر الوجهات المضافة تحت «مجلدات التخزين» في مكتبة الوسائط.
    </p>
    <button type="button" className={secondary} disabled={!!busy} onClick={() => void action('reload', () => refresh())}>
      <RefreshCw size={15} aria-hidden /> تحديث الحسابات
    </button>
    {!data && !message && <p role="status" className="text-sm">جارٍ جلب حسابات التخزين…</p>}
    {data && <StorageAccountsPanel accounts={data.accounts} onChanged={() => refresh()} />}
    {data?.accountsError && <p role="status" className="text-sm text-slate-600">حسابات الخادم الخارجية غير متاحة حاليًا. يمكنك إضافة حساب Drive أو Dropbox من مدار.</p>}
    {data && !data.accountsError && !data.accounts.length && (
      <div className="space-y-1 rounded-lg border border-slate-200 bg-slate-50 p-3 text-sm text-slate-700" role="status">
        <p className="font-semibold text-slate-900">لا توجد حسابات وجهات متعددة على الخادم</p>
        <p>أضف حساب Drive أو Dropbox من اللوحة أعلاه، أو اختر حسابًا مهيأ على الخادم بعد تحديث القائمة.</p>
      </div>
    )}
    {!!data?.accounts.length && <form className="space-y-3" onSubmit={event => {
      event.preventDefault();
      if (!valid) return;
      void action('save', async () => {
        await apiFetch(endpoint, { method: 'POST', json: payload });
        setDraft(previous => ({ ...previous, label: '', root: '' }));
        setMessage({ text: 'أُضيفت الوجهة. يمكنك اختيارها من مجلدات التخزين في مكتبة الوسائط.' });
        await refresh();
      });
    }}>
      <div className="grid min-w-0 gap-3 md:grid-cols-2">
        <label className="grid min-w-0 gap-1 text-sm">اسم الوجهة
          <input required maxLength={100} className={input} disabled={!!busy} value={draft.label} onChange={event => setDraft({ ...draft, label: event.target.value })} />
        </label>
        <label className="grid min-w-0 gap-1 text-sm">حساب التخزين
          <select required className={input} disabled={!!busy} value={draft.remote} onChange={event => setDraft({ ...draft, remote: event.target.value, root: '' })}>
            <option value="">اختر حسابًا</option>
            {data.accounts.map(account => <option key={account.remote} value={account.remote}>{providers[account.provider]} · {account.label || account.remote}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-sm">المحطة
          <select required className={input} disabled={!!busy} value={draft.stationId} onChange={event => setDraft({
            ...draft, stationId: event.target.value, excludedStationIds: [], excludedRoleIds: [],
          })}>
            <option value="">اختر محطة</option>
            {data.allStations && <option value={ALL_STORAGE_STATIONS}>كل المحطات</option>}
            {data.stations.map(station => <option key={station.id} value={station.id}>{station.name}</option>)}
          </select>
        </label>
        <label className="grid min-w-0 gap-1 text-sm">مسار المجلد في الحساب
          <input required={provider === 'smb'} maxLength={1024} className={input} disabled={!!busy} value={draft.root}
            placeholder={provider === 'smb' ? 'اسم المشاركة/المجلد' : 'اختياري لاستخدام جذر الحساب'}
            onChange={event => setDraft({ ...draft, root: event.target.value })} />
        </label>
      </div>
      {shared && <details className="rounded-lg border border-slate-200 bg-slate-50 px-3">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-semibold text-slate-800">
          ما عدا المحطات أو الأدوار التالية{exceptionCount > 0 ? ' (' + exceptionCount + ')' : ''}
        </summary>
        <div className="grid gap-3 pb-3 sm:grid-cols-2">
          {([{ field: 'excludedStationIds', options: stationOptions, title: 'المحطات المستثناة' },
            { field: 'excludedRoleIds', options: roleOptions, title: 'الأدوار المستثناة' }] as const).map(({ field, options, title }) => (
            <fieldset key={field} disabled={!!busy} className="min-w-0">
              <legend className="pb-1 text-sm font-semibold text-slate-800">{title}</legend>
              <div className="max-h-56 overflow-y-auto rounded-lg border border-slate-200 bg-white px-2">
                {options.map(option => <label key={option.id} className="flex min-h-11 items-center gap-2 text-sm">
                  <input type="checkbox" checked={draft[field].includes(option.id)}
                    onChange={event => toggleException(field, option.id, event.target.checked)} />
                  <span className="min-w-0 wrap-anywhere">{option.name}</span>
                </label>)}
              </div>
            </fieldset>
          ))}
        </div>
      </details>}
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={draft.writable} disabled={!!busy} onChange={event => setDraft({ ...draft, writable: event.target.checked })} />
        السماح بالرفع وإدارة الملفات لمن لديه الصلاحية
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="button" className={secondary} disabled={!valid || !!busy} onClick={() => void action('test', async () => {
          await apiFetch(endpoint + '/test', { method: 'POST', json: payload });
          setMessage({ text: 'نجح اختبار قراءة المجلد.' });
        })}>{busy === 'test' ? 'جارٍ الاختبار…' : 'اختبار الوصول'}</button>
        <button type="submit" disabled={!valid || !!busy} className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-600 px-3 text-sm font-bold text-white hover:bg-blue-700 disabled:opacity-50">
          <Plus size={16} aria-hidden /> {busy === 'save' ? 'جارٍ الحفظ…' : 'إضافة وجهة'}
        </button>
      </div>
    </form>}
    {message && <p role={message.error ? 'alert' : 'status'} className={message.error ? 'text-sm text-rose-700' : 'text-sm text-emerald-800'}>{message.text}</p>}
    {!!data?.destinations.length && <section aria-label="الوجهات المحفوظة">
      <h3 className="font-bold">الوجهات المحفوظة</h3>
      <ul className="mt-2 divide-y divide-slate-200 border-y border-slate-200">
        {data.destinations.map(item => <li key={item.id} className="flex min-w-0 items-center justify-between gap-2 py-2">
          <div className="min-w-0 break-words">
            <p className="text-sm font-semibold">{item.label}</p>
            <p className="text-xs text-slate-600">{providers[item.provider]} · {item.stationId === ALL_STORAGE_STATIONS ? 'كل المحطات' : data.stations.find(station => station.id === item.stationId)?.name} · {item.writable ? 'قراءة ورفع' : 'قراءة فقط'}{!item.managed && ' · إعداد الخادم'}</p>
            {(!!item.excludedStationIds?.length || !!item.excludedRoleIds?.length) && <p className="text-xs text-slate-700">
              ما عدا {[...(item.excludedStationIds ?? []).map(id => stationOptions.find(station => station.id === id)?.name ?? id),
                ...(item.excludedRoleIds ?? []).map(id => roleOptions.find(role => role.id === id)?.name ?? id)].join('، ')}
            </p>}
          </div>
          {item.managed && <button type="button" aria-label={'فصل ' + item.label} title="فصل الوجهة" className={secondary} disabled={!!busy}
            onClick={async () => {
              if (!await confirmDialog({ title: 'فصل وجهة التخزين', message: 'ستتوقف متابعة هذا المجلد والرفع إليه من مدار. ستبقى ملفاته في خدمة التخزين.', confirmLabel: 'فصل الوجهة', danger: true })) return;
              void action(item.id, async () => {
                await apiFetch(endpoint + '/' + encodeURIComponent(item.id), { method: 'DELETE' });
                setMessage({ text: 'فُصلت الوجهة.' });
                await refresh();
              });
            }}><Trash2 size={16} aria-hidden /></button>}
        </li>)}
      </ul>
    </section>}
  </div>;
}
