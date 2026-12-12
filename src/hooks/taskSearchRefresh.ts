import type { DataStoreEvent } from '../services/dataStore';

const SAVE_PRIORITY_MS = 120;

// One scheduler per active query and account. Only notification delivery is
// shared. Every refresh still performs an authorized, uncached HTTP request.
export function createTaskSearchRefresh(
  state: () => { pending: number; online: boolean; browserOnline: boolean; retryAt: number | null },
  invalidate: () => void,
  refresh: () => void,
) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  const run = () => {
    if (timer === undefined) return;
    cancel();
    if (state().browserOnline) refresh();
  };
  const check = () => {
    if (timer === undefined) return;
    const { pending, online, retryAt } = state();
    if (!pending || !online || retryAt !== null) run();
  };
  const schedule = () => {
    if (timer !== undefined) return;
    // Never retain old hits or a pending click during a permissions change.
    invalidate();
    timer = setTimeout(run, SAVE_PRIORITY_MS);
    // A single pull can publish both server-revision and data-changed.
    queueMicrotask(check);
  };
  const onEvent = (event: DataStoreEvent) => {
    if (event.type === 'storage-warning' || (event.type === 'sync-status' && event.browserOnline === false)) {
      cancel();
      invalidate();
    } else if (event.type === 'sync-status') {
      if (timer !== undefined) queueMicrotask(check);
    } else if (event.type === 'server-revision' ||
      (event.type === 'data-changed' && event.collections.some(name =>
        name === 'tasks' || name === 'settings' || name === 'roles' || name === 'users'))) {
      schedule();
    }
  };
  return { schedule, cancel, onEvent };
}
