import { useEffect, useState } from 'react';
import { LockKeyholeOpen, RefreshCw } from 'lucide-react';
import { apiFetch } from '../../services/http';
import { promptDialog } from '../../services/dialogs';
import { EDIT_LOCK_LABELS, type EditLockTarget } from '../../shared/collections';
import { appLocale, zoneOptions } from '../../shared/dateFormat';

type Lease = { id: string; version: number; collection: EditLockTarget; title: string; userName: string; expiresAt: string };

export function EditLockManager() {
  const [leases, setLeases] = useState<Lease[]>();
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');

  const refresh = async () => {
    const { data } = await apiFetch<{ data: Lease[] }>('/api/v1/admin/edit-locks');
    setLeases(data);
  };
  const change = async (release?: Lease) => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      if (release) {
        const reason = (await promptDialog({
          title: 'فك قفل التحرير',
          message: `القفل الحالي على «${release.title}» لدى ${release.userName}. اطلب منه حفظ عمله أو الاحتفاظ بمسودته إن أمكن.`,
          label: 'سبب فك القفل', required: true, confirmLabel: 'فك القفل',
        }))?.trim();
        if (!reason) return;
        await apiFetch('/api/v1/admin/edit-locks/revoke', { method: 'POST', json: { id: release.id, version: release.version, reason } });
        setMessage(`فُك قفل «${release.title}» وسُجّل السبب في سجل التدقيق.`);
      }
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'تعذّر تحديث أقفال التحرير');
    } finally {
      setBusy(false);
    }
  };
  useEffect(() => { void change(); }, []);

  return <section className="space-y-3 rounded-xl border border-slate-200 p-3 sm:p-4" aria-label="أقفال التحرير">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold text-slate-900">أقفال التحرير</h3>
      <button type="button" disabled={busy} onClick={() => void change()} className="workspace-popover-item w-auto border border-slate-300">
        <RefreshCw className="size-4" aria-hidden /> تحديث الأقفال
      </button>
    </header>
    {error && <p role="alert" className="text-sm text-rose-700">{error}</p>}
    {message && <p role="status" className="text-sm text-emerald-800">{message}</p>}
    {!leases && busy && <p role="status" className="text-sm text-slate-600">جارٍ قراءة الأقفال…</p>}
    {leases?.length === 0 && <p className="text-sm text-slate-600">لا توجد أقفال تحرير نشطة في نطاقك.</p>}
    {leases && <ul className="divide-y divide-slate-200">
      {leases.map(lease => <li key={lease.id} className="flex flex-wrap items-center gap-2 py-2">
        <div className="min-w-0 flex-1 basis-40">
          <p className="font-semibold [overflow-wrap:anywhere]">{lease.title}</p>
          <p className="text-sm text-slate-600">{EDIT_LOCK_LABELS[lease.collection]} · {lease.userName} · ينتهي {new Date(lease.expiresAt).toLocaleTimeString(appLocale(), { ...zoneOptions(), timeStyle: 'short' })}</p>
        </div>
        <button type="button" disabled={busy} onClick={() => void change(lease)} aria-label={`فك قفل ${lease.title}`}
          className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50">
          <LockKeyholeOpen className="size-4" aria-hidden /> فك القفل
        </button>
      </li>)}
    </ul>}
  </section>;
}
