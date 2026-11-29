import React, { useEffect, useState } from 'react';
import type { CollectionName } from '../../shared/collections';
import { dataStore } from '../../services/dataStore';

export function CollectionPager({ collection, query = '', noun }: { collection: CollectionName; query?: string; noun: string }) {
  const text = query.trim();
  const [searchBusy, setSearchBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [, setRevision] = useState(0);

  useEffect(() => {
    if (!text) { setSearchBusy(false); setError(''); return; }
    const controller = new AbortController();
    setSearchBusy(true);
    setError('');
    const timer = window.setTimeout(() => {
      void dataStore.searchCollection(collection, text, controller.signal)
        .then(() => setRevision(value => value + 1))
        .catch((err: unknown) => { if (!controller.signal.aborted) setError(err instanceof Error ? err.message : 'تعذر البحث في السجلات'); })
        .finally(() => { if (!controller.signal.aborted) setSearchBusy(false); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [collection, text]);

  const hasMore = text ? dataStore.collectionSearchHasMore(collection, text) : dataStore.collectionHasMore(collection);
  if (!hasMore && !busy && !searchBusy && !error) return null;
  const load = async () => {
    if (busy || searchBusy) return;
    setBusy(true);
    setError('');
    try {
      if (text) await dataStore.loadMoreSearchCollection(collection, text);
      else await dataStore.loadMoreCollection(collection);
      setRevision(value => value + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'تعذر تحميل المزيد');
    } finally { setBusy(false); }
  };
  return <div className="flex flex-wrap items-center justify-center gap-3 border-t border-slate-100 py-3">
    {(busy || searchBusy) && <span role="status" className="text-xs text-slate-600">جارٍ تحميل {noun}…</span>}
    {hasMore && <button type="button" disabled={busy || searchBusy} onClick={() => void load()} className="min-h-11 rounded-lg px-4 text-sm font-semibold text-blue-700 hover:bg-blue-50 disabled:opacity-60">عرض المزيد من {noun}</button>}
    {text && hasMore && !searchBusy && <span role="status" className="text-xs text-slate-500">تظهر نتائج البحث تدريجيًا</span>}
    {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
  </div>;
}
