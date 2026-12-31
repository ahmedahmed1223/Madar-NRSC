import type { SyncScope } from './dataSyncOutbox';

/**
 * A reload skips React cleanup. Save the originating account and database with
 * each attempted lease so recovery cannot release a matching ID in another workspace.
 */
const KEY = 'nrcs-held-locks:v2';
type HeldLock = { id: string; scope: SyncScope };

function read(): HeldLock[] {
  try {
    const value = JSON.parse(sessionStorage.getItem(KEY) || '[]');
    return Array.isArray(value) ? value.filter((lease): lease is HeldLock =>
      typeof lease?.id === 'string' && typeof lease.scope?.userId === 'string' && typeof lease.scope?.dbId === 'string') : [];
  } catch {
    return [];
  }
}

function write(leases: HeldLock[]) {
  try {
    if (leases.length) sessionStorage.setItem(KEY, JSON.stringify(leases));
    else sessionStorage.removeItem(KEY);
  } catch {
    // storage blocked: unload release and lock expiry still apply
  }
}

function matches(lease: HeldLock, id: string, scope: SyncScope) {
  return lease.id === id && lease.scope.userId === scope.userId && lease.scope.dbId === scope.dbId;
}

export function rememberHeldLock(id: string, scope: SyncScope) {
  const leases = read();
  if (!leases.some(lease => matches(lease, id, scope))) write([...leases, { id, scope }]);
}

export function forgetHeldLock(id: string, scope: SyncScope) {
  write(read().filter(lease => !matches(lease, id, scope)));
}

/** The list is cleared as it is read. Older entries without scope have no release authority. */
export function takeOrphanedLocks(): HeldLock[] {
  const leases = read();
  write([]);
  return leases;
}

/**
 * Asks the server to drop the lock if, and only if, this user holds it. Works while the page is
 * unloading (keepalive) and before the local data has loaded, when the store cannot write yet.
 */
export async function releaseLockIdOnServer(id: string, syncScope: SyncScope): Promise<boolean> {
  try {
    const response = await fetch('/api/v1/data/locks/release', {
      method: 'POST',
      keepalive: true,
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json', 'X-NRCS-Client': 'web' },
      body: JSON.stringify({ id, syncScope }),
    });
    return response.ok;
  } catch {
    return false;
  }
}
