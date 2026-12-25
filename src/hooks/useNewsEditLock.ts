import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { apiService } from '../services/api';
import { authClient } from '../services/authClient';
import { dataStore } from '../services/dataStore';
import { forgetHeldLock, rememberHeldLock } from '../services/heldLocks';
import { EDIT_LOCK_TTL_MS, EditLock, EditLockTarget, isLockActive, isOwnLock, lockIdFor } from '../shared/collections';

export type EditLockStatus = 'none' | 'acquiring' | 'held' | 'locked';

const HEARTBEAT_MS = Math.floor(EDIT_LOCK_TTL_MS / 3);
const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(() => notify());

/**
 * Holds the edit lock on a story while the editor is open so colleagues cannot save over
 * the work in progress. Renews it periodically, releases it on close, and reports when
 * someone else holds (or takes over) the story.
 */
export function useNewsEditLock(newsId: string | undefined, canEdit = true) {
  // Reading a story one may not edit never asks for its lock (the server would refuse it, and a
  // reader must not block the writer); colleagues' locks are still shown.
  return useEditLock('news', newsId, canEdit);
}

/** Generic edit lock for lockable collections (stories and programme episodes). */
export function useEditLock(collection: EditLockTarget, entityId: string | undefined, enabled = true, scopeIsCurrent?: () => boolean) {
  const newsId = enabled ? entityId : undefined;
  const [status, setStatus] = useState<EditLockStatus>('none');
  const [holder, setHolder] = useState<EditLock | null>(null);
  const [waited, setWaited] = useState(false);
  const me = authClient.getSession()?.user.id;
  const entry = useSyncExternalStore(subscribeWorkspace, () => me ? dataStore.workspaceEntryScope(me) : null, () => null);
  const [leaseEntry, setLeaseEntry] = useState<string | null>(null);
  // Read-only: report a colleague's live lock (so the screen can say who is writing) without taking one.
  const [watched, setWatched] = useState<EditLock | null>(null);
  useEffect(() => {
    if (enabled || !entityId || !entry || (scopeIsCurrent && !scopeIsCurrent())) {
      setWatched(null);
      return;
    }
    const look = () => {
      if (!me || dataStore.workspaceEntryScope(me) !== entry || (scopeIsCurrent && !scopeIsCurrent())) return;
      const lock = apiService.getEditLocks().find((l) => l.id === lockIdFor(collection, entityId));
      setWatched(lock && isLockActive(lock) && lock.userId !== me ? lock : null);
    };
    look();
    const off = dataStore.subscribe((evt) => {
      if (evt.type === 'data-changed' && evt.collections.includes('editLocks')) look();
    });
    const timer = setInterval(look, 30_000);
    return () => {
      off();
      clearInterval(timer);
    };
  }, [collection, entityId, enabled, entry, me, scopeIsCurrent]);
  const acquireRef = useRef<(explicit?: boolean) => Promise<void>>(async () => undefined);
  const pendingRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    setLeaseEntry(entry);
    setWaited(false);
    setHolder(null);
    setStatus('none');
    acquireRef.current = async () => undefined;
    const dbId = me && dataStore.workspaceDatabase(me);
    if (!newsId || !entry || !me || !dbId || (scopeIsCurrent && !scopeIsCurrent())) return;
    const scope = { userId: me, dbId };
    const inOrigin = () => authClient.getSession()?.user.id === me && dataStore.workspaceEntryScope(me) === entry &&
      (!scopeIsCurrent || scopeIsCurrent());
    let held = false;
    let mayHoldLock = false;
    const lockId = lockIdFor(collection, newsId);
    const rememberLock = () => {
      mayHoldLock = true;
      rememberHeldLock(lockId, scope);
    };
    let acquiring = false;
    let disposed = false;
    const acquire = (explicit = false) => {
      if (disposed || acquiring || !inOrigin()) return pendingRef.current;
      acquiring = true;
      const previous = pendingRef.current;
      const pending = (async () => {
        // Serialize lifecycles so a late release cannot clear the next editor's lease.
        try {
          await previous;
          if (disposed || !inOrigin()) return;
          // A timed-out/offline release may still be queued. Never replace that
          // delete with an upsert lacking the acknowledged server version.
          if (dataStore.hasPendingWrite('editLocks', lockId)) {
            const outcome = await dataStore.awaitWrite('editLocks', lockId);
            if (disposed || !inOrigin()) return;
            if (outcome.pending || dataStore.hasPendingWrite('editLocks', lockId)) {
              setStatus('none');
              return;
            }
          }
          setStatus('acquiring');
          rememberLock(); // the server can grant it before the browser gets the reply
          const lock = await apiService.acquireEditLock(collection, newsId, explicit);
          if (disposed || !inOrigin()) return;
          held = !!lock && lock.userId === me && isLockActive(lock);
          // Losing the response leaves the lease's server state unknown, so keep its recovery record.
          if (!held && lock !== undefined) {
            mayHoldLock = false;
            forgetHeldLock(lockId, scope);
          }
          setHolder(held ? null : lock ?? null);
          if (!held && lock && isLockActive(lock)) setWaited(true);
          setStatus(held ? 'held' : lock && (isLockActive(lock) || lock.revokedAt) ? 'locked' : 'none');
        } catch {
          if (!disposed && inOrigin()) setStatus('none');
        } finally {
          acquiring = false;
        }
      })();
      pendingRef.current = pending;
      return pending;
    };
    acquireRef.current = acquire;
    const evaluate = () => {
      if (disposed || acquiring || !inOrigin()) return;
      const lock = apiService.getEditLocks().find(l => l.id === lockId);
      if (lock?.revokedAt && lock.userId === me) {
        held = false;
        setHolder(lock);
        setStatus('locked');
        return;
      }
      if (lock && isLockActive(lock)) {
        held = lock.userId === me;
        if (held) rememberLock();
        else setWaited(true);
        setHolder(held ? null : lock);
        setStatus(held ? 'held' : 'locked');
      } else {
        held = false;
        void acquire();
      }
    };
    const foreign = apiService.getForeignLock(newsId, collection);
    const revoked = apiService.getEditLocks().find(lock => lock.id === lockId && lock.revokedAt && lock.userId === me);
    if (revoked) {
      setHolder(revoked);
      setStatus('locked');
    } else if (foreign) {
      setWaited(true);
      setHolder(foreign);
      setStatus('locked');
    } else {
      void acquire();
    }

    const renew = () => {
      if (held) void acquire();
      else evaluate();
    };
    let heartbeat = setInterval(renew, HEARTBEAT_MS);

    const subscribe = () => dataStore.subscribe((evt) => {
      if (evt.type === 'data-changed' && evt.collections.includes('editLocks')) evaluate();
    });
    let unsubscribe = subscribe();

    // Best-effort release when the tab closes; otherwise the lock simply expires.
    const onUnload = () => {
      disposed = true;
      clearInterval(heartbeat);
      unsubscribe();
      // A request still in flight may be granted after the page is gone, so release then too;
      // this endpoint only removes a lock the server shows as ours.
      if (!mayHoldLock || !inOrigin()) return;
      void apiService.releaseLockIdOnServer(lockId, scope);
    };
    // pagehide runs only after navigation is accepted, unlike a cancellable beforeunload.
    const onRestore = (event: PageTransitionEvent) => {
      if (!event.persisted || !inOrigin()) return;
      disposed = false;
      heartbeat = setInterval(renew, HEARTBEAT_MS);
      unsubscribe = subscribe();
      void dataStore.pull().then(evaluate);
    };
    window.addEventListener('pagehide', onUnload);
    window.addEventListener('pageshow', onRestore);

    return () => {
      disposed = true;
      clearInterval(heartbeat);
      unsubscribe();
      window.removeEventListener('pagehide', onUnload);
      window.removeEventListener('pageshow', onRestore);
      if (!mayHoldLock || !inOrigin()) return;
      // Queue the release even if acquisition is still in flight. Keep the reload
      // recovery record until the same workspace confirms the lease is gone.
      const previous = pendingRef.current;
      const release = apiService.releaseEditLock(collection, newsId, scope).then((released) => {
        if (!released || !inOrigin() || dataStore.hasPendingWrite('editLocks', lockId)) return;
        const current = apiService.getEditLocks().find(l => l.id === lockId);
        if (!isOwnLock(current, me)) forgetHeldLock(lockId, scope);
      }).catch(() => undefined);
      // Keep both acquisition and the actual release in the lifecycle fence.
      // A quick close/reopen must not let the next acquire replace an unsent delete.
      pendingRef.current = Promise.allSettled([previous, release]).then(() => undefined);
    };
  }, [collection, newsId, entry, me, scopeIsCurrent]);

  const current = !!entry && leaseEntry === entry && (!scopeIsCurrent || scopeIsCurrent());
  return {
    status: current ? status : 'none' as EditLockStatus,
    holder: current ? holder : null,
    becameAvailable: current && waited && status === 'held',
    dismissAvailability: () => setWaited(false),
    /** A colleague holding the lock while this screen only reads (no lock requested). */
    readerSees: current ? watched : null,
    /** Editors (news.edit_any) may take a story over from a colleague. */
    takeOver: () => acquireRef.current(true),
  };
}
