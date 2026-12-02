import { useEffect, useState } from 'react';
import type { CollectionName } from '../shared/collections';
import { dataStore } from '../services/dataStore';

export interface CompleteCollectionsState {
  status: 'waiting' | 'loading' | 'ready' | 'error';
  completed: number;
  total: number;
  error?: string;
  retry: () => void;
}

/** Fetch every canonical server page before a screen labels its cross-history calculation complete. */
export function useCompleteCollections(collections: readonly CollectionName[]): CompleteCollectionsState {
  const key = [...new Set(collections)].sort().join('|');
  const names = [...new Set(collections)];
  const [attempt, setAttempt] = useState(0);
  const [state, setState] = useState<Omit<CompleteCollectionsState, 'retry'>>({ status: 'waiting', completed: 0, total: names.length });

  useEffect(() => {
    let active = true;
    let started = false;
    let unsubscribeStart = () => {};
    let unsubscribeReset = () => {};
    const start = () => {
      if (started || !dataStore.isReady()) return;
      started = true;
      unsubscribeStart();
      unsubscribeStart = () => {};
      setState({ status: 'loading', completed: 0, total: names.length });
      void Promise.allSettled(names.map(async collection => {
        await dataStore.loadAllCollection(collection);
        if (active) setState(current => ({ ...current, status: 'loading', completed: Math.min(names.length, current.completed + 1) }));
      })).then(results => {
        if (!active) return;
        const failures = results.flatMap((result, index) => result.status === 'rejected' ? [names[index]] : []);
        setState(failures.length
          ? { status: 'error', completed: names.length - failures.length, total: names.length, error: `لم يكتمل تحميل: ${failures.join('، ')}` }
          : { status: 'ready', completed: names.length, total: names.length });
        if (!failures.length) {
          unsubscribeReset = dataStore.subscribe(event => {
            if (!active || event.type !== 'data-changed') return;
            if (names.some(name => event.collections.includes(name) && dataStore.collectionHasMore(name))) {
              unsubscribeReset();
              unsubscribeReset = () => {};
              setAttempt(value => value + 1);
            }
          });
        }
      });
    };
    start();
    if (!started) unsubscribeStart = dataStore.subscribe(() => start());
    return () => { active = false; unsubscribeStart(); unsubscribeReset(); };
  }, [key, attempt]);

  return { ...state, retry: () => setAttempt(value => value + 1) };
}

export function CollectionCompletenessNotice({ state, label }: { state: CompleteCollectionsState; label: string }) {
  if (state.status === 'ready') return null;
  if (state.status === 'error') return <div role="alert" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-950">
    <span>{state.error}. لا تُعد الأرقام والقوائم مكتملة.</span>
    <button type="button" onClick={state.retry} className="min-h-11 rounded-lg border border-amber-400 bg-white px-3 font-semibold">إعادة المحاولة</button>
  </div>;
  return <p role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-blue-900">{state.status === 'waiting' ? `بانتظار مزامنة ${label}…` : `جار تحميل بقية ${label} (${state.completed}/${state.total})؛ ستظهر الحسابات كاملة بعد اكتمال التحميل.`}</p>;
}
