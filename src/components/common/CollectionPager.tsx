import { ChevronDown, LoaderCircle, RotateCcw } from 'lucide-react';
import { useEffect, useState } from 'react';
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
  const pending = busy || searchBusy;
  const status = searchBusy ? 'جارٍ البحث…' : 'جارٍ تحميل ' + noun + '…';
  return <div className="flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 border-t border-slate-200 px-2 py-3">
    {pending && <span role="status" className="sr-only">{status}</span>}
    {(hasMore || pending || searchFailed) && (
      <button type="button" disabled={pending} aria-busy={pending} onClick={() => {
        if (searchFailed) setSearchAttempt(value => value + 1);
        else void load();
      }} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-xl border border-slate-300 bg-white px-4 text-sm font-semibold text-blue-700 transition-colors enabled:hover:border-blue-400 enabled:hover:bg-blue-50 disabled:cursor-wait disabled:text-slate-600 lg:pointer-fine:min-h-9">
        {pending ? <LoaderCircle className="size-4 animate-spin" aria-hidden />
          : searchFailed ? <RotateCcw className="size-4" aria-hidden /> : <ChevronDown className="size-4" aria-hidden />}
        {pending ? status : searchFailed ? 'إعادة البحث' : 'تحميل المزيد من ' + noun}
      </button>
    )}
    {text && hasMore && !pending && !error && <span className="text-xs text-slate-600">تظهر نتائج البحث تدريجيًا</span>}
    {error && <span role="alert" className="max-w-full text-xs text-red-700 [overflow-wrap:anywhere]">{error}</span>}
  </div>;
}
