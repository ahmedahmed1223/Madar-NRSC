import { apiFetch, withRequestDeadline } from '../../services/http';

export type TickerFocus = { id: string; title: string };

/** One active read per mounted ticker. Hiding a tab pauses the next poll
 * without discarding a slow response when the user switches tabs briefly. */
export function watchTickerFocus(publish: (items: TickerFocus[]) => void) {
  let nextRead = 0;
  let timer: number | undefined;
  let request: AbortController | undefined;
  const refresh = async () => {
    window.clearTimeout(timer);
    if (document.hidden || navigator.onLine === false || request) return;
    const remaining = nextRead - performance.now();
    if (remaining > 0) {
      timer = window.setTimeout(refresh, Math.ceil(remaining));
      return;
    }
    nextRead = performance.now() + 60_000;
    const current = request = new AbortController();
    try {
      const result = await withRequestDeadline(30_000,
        signal => apiFetch<{ items: TickerFocus[] }>('/api/v1/work-focus?view=ticker', { cache: 'no-store', signal }),
        current.signal);
      if (!current.signal.aborted) publish(result.items);
    } catch {
      if (!current.signal.aborted) publish([]);
    } finally {
      if (request === current) {
        request = undefined;
        void refresh();
      }
    }
  };
  const stop = () => {
    window.clearTimeout(timer);
    request?.abort();
    request = undefined;
    nextRead = 0;
  };
  const offline = () => { stop(); publish([]); };
  void refresh();
  document.addEventListener('visibilitychange', refresh);
  window.addEventListener('online', refresh);
  window.addEventListener('offline', offline);
  return () => {
    stop();
    document.removeEventListener('visibilitychange', refresh);
    window.removeEventListener('online', refresh);
    window.removeEventListener('offline', offline);
  };
}
