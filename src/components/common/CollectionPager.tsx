import React, { useEffect, useState } from 'react';
import type { CollectionName } from '../../shared/collections';
import { dataStore } from '../../services/dataStore';

export function CollectionPager({ collection, query = '', noun, searchExternally = false }: {
  collection: CollectionName; query?: string; noun: string; searchExternally?: boolean;
}) {
  const text = query.trim();
  const [searchBusy, setSearchBusy] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [searchAttempt, setSearchAttempt] = useState(0);
  const [searchFailed, setSearchFailed] = useState(false);
  const [, setRevision] = useState(0);

  useEffect(() => {
    setSearchFailed(false);
    if (!text || searchExternally) { setSearchBusy(false); setError(''); return; }
    const controller = new AbortController();
    setSearchBusy(true);
    setError('');
    const timer = window.setTimeout(() => {
      void dataStore.searchCollection(collection, text, controller.signal)
        .then(() => setRevision(value => value + 1))
        .catch((err: unknown) => {
          if (controller.signal.aborted) return;
          setSearchFailed(true);
          setError(err instanceof Error ? err.message : 'تعذر البحث في السجلات');
        })
        .finally(() => { if (!controller.signal.aborted) setSearchBusy(false); });
    }, 180);
    return () => { window.clearTimeout(timer); controller.abort(); };
  }, [collection, text, searchAttempt, searchExternally]);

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
    {hasMore && !searchFailed && <button type="button" disabled={busy || searchBusy} onClick={() => void load()} className="min-h-11 rounded-lg border border-slate-300 bg-white px-4 text-sm font-semibold text-blue-700 hover:border-blue-400 hover:bg-blue-50 disabled:opacity-60">عرض المزيد من {noun}</button>}
    {text && hasMore && !searchBusy && !searchFailed && <span role="status" className="text-xs text-slate-500">تظهر نتائج البحث تدريجيًا</span>}
    {searchFailed && <button type="button" onClick={() => setSearchAttempt(value => value + 1)}
      className="min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-700 hover:bg-blue-50">إعادة البحث</button>}
    {error && <span role="alert" className="text-xs text-red-700">{error}</span>}
  </div>;
}
