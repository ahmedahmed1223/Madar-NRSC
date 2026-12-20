import { Lock } from 'lucide-react';
import { useState } from 'react';
import type { useEditLock } from '../../hooks/useNewsEditLock';
import { dataStore } from '../../services/dataStore';
import type { EntityRow } from '../../shared/collections';

/** Mounted per document. A new lease can arrive after typing started in warning mode. */
export function EditAvailableNotice({ lease, collection, entityId, dirty, onReload }: {
  lease: ReturnType<typeof useEditLock>; collection: 'news' | 'bulletinStories'; entityId: string;
  dirty: boolean; onReload: (row: EntityRow) => void;
}) {
  const [missing, setMissing] = useState(false);
  if (!lease.becameAvailable) return null;
  const reload = () => {
    // The lease is acquired after a sync. Never overwrite a pending local change.
    const row = dataStore.confirmedRow(collection, entityId);
    if (!row?.d || row.deleted || row.d.deletedAt || dataStore.hasPendingWrite(collection, entityId)) {
      setMissing(true);
      void dataStore.pull();
      return;
    }
    onReload(row);
    setMissing(false);
    lease.dismissAvailability();
  };
  return <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 text-sm text-emerald-900">
    <strong>أصبحت المادة متاحة للتحرير</strong>
    <button type="button" className="min-h-11 px-2 font-semibold underline disabled:opacity-60" disabled={dirty} onClick={reload}>إعادة تحميل النسخة المحفوظة</button>
    {dirty ? 'احفظ تغييراتك أولًا.' : missing ? 'انتظر اكتمال المزامنة ثم أعد المحاولة.' : null}
    <button type="button" className="ms-auto min-h-11 px-2" onClick={lease.dismissAvailability}>إخفاء التنبيه</button>
  </div>;
}

export function EditLeaseNotice({ lease }: { lease: ReturnType<typeof useEditLock> }) {
  if (lease.status === 'held' || lease.status === 'none') return null;
  if (lease.status === 'acquiring') return <p role="status" className="text-sm text-slate-600">جارٍ التحقق من قفل التحرير…</p>;
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
    <Lock className="size-4 shrink-0" aria-hidden />
    {lease.holder?.revokedAt ? 'فكّت الإدارة قفل تحريرك. راجع أحدث نسخة قبل مواصلة العمل.' : `يحرّر هذا السجل الآن ${lease.holder?.userName || 'زميل آخر'}.`}
    {lease.holder?.revokedAt && <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => void lease.takeOver()}>طلب التحرير مجددًا</button>}
  </div>;
}
