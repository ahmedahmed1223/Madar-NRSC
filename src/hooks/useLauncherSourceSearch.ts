import { useEffect, useState } from 'react';
import { dataStore } from '../services/dataStore';
import { withRequestDeadline } from '../services/http';
import { TASK_LAUNCHER_QUERY_LENGTH, type ExtendedLauncherResults, type ExtendedLauncherSource } from '../shared/taskLauncherSearch';

export function useLauncherSourceSearch(
  source: ExtendedLauncherSource | undefined, query: string, userId: string, dbId: string | null,
) {
  const [generation, setGeneration] = useState(0);
  const [retrieved, setRetrieved] = useState<{ key: string; result: ExtendedLauncherResults | null }>();
  const key = source && userId && dbId && query.length >= 2 && query.length <= TASK_LAUNCHER_QUERY_LENGTH
    ? JSON.stringify([source, query, userId, dbId, generation]) : null;

  useEffect(() => {
    if (!source || !key) return;
    setRetrieved(undefined);
    const refresh = () => setGeneration(value => value + 1);
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const result = await withRequestDeadline(4_000,
          signal => dataStore.searchLauncherSource(source, query, signal), controller.signal);
        if (!controller.signal.aborted) setRetrieved({ key, result });
      } catch {
        if (!controller.signal.aborted) setRetrieved({ key, result: null });
      }
    }, 180);
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'storage-warning' || event.type === 'server-revision' ||
          (event.type === 'data-changed' && event.collections.some(name =>
            name === source || name === 'users' || name === 'roles' || name === 'settings'))) refresh();
    });
    window.addEventListener('online', refresh);
    window.addEventListener('offline', refresh);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
      unsubscribe();
      window.removeEventListener('online', refresh);
      window.removeEventListener('offline', refresh);
    };
  }, [source, key, query]);

  const current = key && retrieved?.key === key ? retrieved.result : undefined;
  return { hits: current?.hits, pending: !!key && current === undefined, incomplete: !!current?.incomplete, unavailable: current === null };
}
