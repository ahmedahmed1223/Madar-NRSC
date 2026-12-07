import { useCallback, useEffect, useState } from 'react';
import { apiFetch } from '../../services/http';
import { approveCgWorkTask } from '../../services/cgWork';
import { notify } from '../../services/notify';

interface ReviewRow {
  id: string;
  version: number;
  employee?: string;
  title: string;
  area?: 'urgent' | 'ticker' | 'bulletin';
  date: string;
  urgentCount: number;
  tickerPublished: boolean;
}

export function CgWorkReview({ onApproved, revision }: { onApproved: () => Promise<void>; revision: number }) {
  const [rows, setRows] = useState<ReviewRow[]>([]);
  const [busy, setBusy] = useState<string>();
  const [error, setError] = useState('');
  const refresh = useCallback(async (signal?: AbortSignal) => {
    try {
      const result = await apiFetch<{ rows: ReviewRow[] }>('/api/v1/cg/work-review', { signal, cache: 'no-store' });
      setRows(result.rows);
      setError('');
    } catch (err) {
      if (!signal?.aborted) setError(err instanceof Error ? err.message : 'تعذّر تحميل إنجازات الجرافيك.');
    }
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    void refresh(controller.signal);
    return () => controller.abort();
  }, [refresh, revision]);
  async function approve({ id, version }: ReviewRow) {
    if (busy) return;
    setBusy(id);
    setError('');
    try {
      await approveCgWorkTask(id, version);
      setRows(current => current.filter(row => row.id !== id));
      notify({ type: 'success', message: 'اعتُمد إنجاز الجرافيك اليومي.' });
      await onApproved();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذّر اعتماد الإنجاز.');
    } finally {
      setBusy(undefined);
    }
  }
  if (!rows.length && !error) return null;
  return <section className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:p-5">
    <h2 className="font-bold">إنجازات الجرافيك بانتظار الاعتماد</h2>
    {error && <div role="alert" className="rounded-lg bg-rose-50 p-3 text-rose-800">
      {error} <button type="button" className="min-h-11 px-2 font-bold" onClick={() => void refresh()}>إعادة التحميل</button>
    </div>}
    {rows.map(row => <div key={row.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 py-2">
      <div><strong>{row.title}</strong><p className="text-sm text-slate-600">{row.employee} · {row.date}
        {row.area === 'urgent' && ' · العواجل المؤكدة: ' + row.urgentCount}
        {row.area === 'ticker' && (row.tickerPublished ? ' · نُشر الشريط' : ' · حُفظ تعديل الشريط')}</p></div>
      <button type="button" className="min-h-11 rounded-lg bg-blue-600 px-3 font-bold text-white hover:bg-blue-700 disabled:opacity-50"
        disabled={Boolean(busy)} onClick={() => void approve(row)}>{busy === row.id ? 'جارٍ الاعتماد…' : 'اعتماد الإنجاز'}</button>
    </div>)}
  </section>;
}
