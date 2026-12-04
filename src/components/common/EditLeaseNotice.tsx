import { Lock } from 'lucide-react';
import type { useEditLock } from '../../hooks/useNewsEditLock';

export function EditLeaseNotice({ lease }: { lease: ReturnType<typeof useEditLock> }) {
  if (lease.status === 'held' || lease.status === 'none') return null;
  if (lease.status === 'acquiring') return <p role="status" className="text-sm text-slate-600">جارٍ التحقق من قفل التحرير…</p>;
  return <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">
    <Lock className="size-4 shrink-0" aria-hidden />
    {lease.holder?.revokedAt ? 'فكّت الإدارة قفل تحريرك. راجع أحدث نسخة قبل مواصلة العمل.' : `يحرّر هذا السجل الآن ${lease.holder?.userName || 'زميل آخر'}.`}
    {lease.holder?.revokedAt && <button type="button" className="min-h-11 px-2 font-semibold underline" onClick={() => void lease.takeOver()}>طلب التحرير مجددًا</button>}
  </div>;
}
