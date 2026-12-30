import { useEffect, useRef, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { ApiError, apiFetch } from '../../services/http';

export function WorkLogCheck({ managerId, employeeId, reveal }: { managerId: string; employeeId: string; reveal?: boolean }) {
  const result = useRef<HTMLDivElement>(null);
  const [attempt, setAttempt] = useState(0);
  const [status, setStatus] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const params = new URLSearchParams({ managerId, employeeId });
    setStatus(undefined);
    void apiFetch<{ reason: string }>('/api/v1/work-log/scope-check?' + params, { signal: controller.signal, cache: 'no-store' })
      .then(data => {
        if (!controller.signal.aborted) setStatus(data?.reason || 'تعذّر التحقق من النطاق.');
      }).catch(error => {
        if (controller.signal.aborted) return;
        if (error instanceof ApiError && error.status === 404) {
          setStatus('تعذّر فحص الحسابين. تأكّد من أنهما نشطان ومتاحان لك.');
        } else if (error instanceof ApiError && error.status === 403) {
          setStatus('لم تعد صلاحية فحص نطاق المراجعة متاحة لك.');
        } else setStatus('تعذّر التحقق. راجع الاتصال ثم أعد الفحص.');
      });
    return () => controller.abort();
  }, [managerId, employeeId, attempt]);
  useEffect(() => {
    if (reveal && status) result.current?.scrollIntoView({ block:'nearest' });
  }, [reveal, status]);
  return <div ref={result} className="flex scroll-mb-36 items-center justify-between gap-2 border-t border-slate-200 pt-2">
    <div className="min-w-0">
      <p role="status"><strong>متابعة إنجاز جديد · </strong>{status ?? 'جارٍ الفحص…'}</p>
      <p className="mt-1 text-xs text-slate-600">تتبع الإنجازات السابقة القسم والمحطة وقت تسجيلها.</p>
    </div>
    <button type="button" aria-label="إعادة فحص متابعة الإنجاز" title="إعادة الفحص" disabled={!status}
      className="inline-grid size-11 shrink-0 place-content-center rounded-lg text-blue-800 hover:bg-blue-50 disabled:opacity-50"
      onClick={() => setAttempt(value => value + 1)}><RotateCw aria-hidden size={16} /></button>
  </div>;
}
