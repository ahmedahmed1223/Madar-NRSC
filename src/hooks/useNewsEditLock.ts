import { useEffect, useRef, useState } from 'react';
import { apiService } from '../services/api';
import { authClient } from '../services/authClient';
import { dataStore } from '../services/dataStore';
import { forgetHeldLock, rememberHeldLock } from '../services/heldLocks';
import { EDIT_LOCK_TTL_MS, EditLock, EditLockTarget, isLockActive, isOwnLock, lockIdFor } from '../shared/collections';

export type EditLockStatus = 'none' | 'acquiring' | 'held' | 'locked';

const HEARTBEAT_MS = Math.floor(EDIT_LOCK_TTL_MS / 3);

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
  const me = authClient.getSession()?.user.id;
  // Read-only: report a colleague's live lock (so the screen can say who is writing) without taking one.
  const [watched, setWatched] = useState<EditLock | null>(null);
  useEffect(() => {
    if (enabled || !entityId) {
      setWatched(null);
      return;
    }
    const look = () => {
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
  }, [collection, entityId, enabled, me]);
  const acquireRef = useRef<(explicit?: boolean) => Promise<void>>(async () => undefined);
  const pendingRef = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    let held = false;
    let mayHoldLock = false;
    const lockId = newsId ? lockIdFor(collection, newsId) : '';
    const rememberLock = () => {
      mayHoldLock = true;
      if (!scopeIsCurrent) rememberHeldLock(lockId);
    };
    let acquiring = false;
    let disposed = false;
    setHolder(null);
    if (!newsId) {
      setStatus('none');
      return;
    }
    const acquire = (explicit = false) => {
      if (disposed || acquiring) return pendingRef.current;
      acquiring = true;
      const previous = pendingRef.current;
      const pending = (async () => {
        // Serialize lifecycles so a late release cannot clear the next editor's lease.
        await previous;
        if (disposed || (scopeIsCurrent && !scopeIsCurrent())) return;
        setStatus('acquiring');
        rememberLock(); // the server can grant it before the browser gets the reply
        try {
          const lock = await apiService.acquireEditLock(collection, newsId, explicit);
          if (disposed || (scopeIsCurrent && !scopeIsCurrent())) return;
          held = !!lock && lock.userId === me && isLockActive(lock);
          // Losing the response leaves the lease's server state unknown, so keep its recovery record.
          if (!held && lock !== undefined) {
            mayHoldLock = false;
            if (!scopeIsCurrent) forgetHeldLock(lockId);
          }
          setHolder(held ? null : lock ?? null);
          setStatus(held ? 'held' : lock && (isLockActive(lock) || lock.revokedAt) ? 'locked' : 'none');
        } catch {
          if (!disposed) setStatus('none');
        } finally {
          acquiring = false;
        }
      })();
      pendingRef.current = pending;
      return pending;
    };
    acquireRef.current = acquire;
    const evaluate = () => {
      if (disposed || acquiring || (scopeIsCurrent && !scopeIsCurrent())) return;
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
      // Scoped leases must never fall back to the unscoped unload/orphan path.
      // If this editor's tab dies, its lease expires rather than deleting in another DB.
      if (!mayHoldLock || scopeIsCurrent) return;
      void apiService.releaseEditLockOnServer(collection, newsId);
    };
    // pagehide runs only after navigation is accepted, unlike a cancellable beforeunload.
    const onRestore = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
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
      if (!mayHoldLock) return;
      // Queue the release now, even if the acquire is still in flight. A reopened editor can
      // then queue its own acquisition, and an interrupted release still has a reload fallback.
      void apiService.releaseEditLock(collection, newsId, scopeIsCurrent).then((released) => {
        if (scopeIsCurrent) return;
        if (!released || dataStore.hasPendingWrite('editLocks', lockId)) return;
        const current = apiService.getEditLocks().find(l => l.id === lockId);
        if (!isOwnLock(current, me)) forgetHeldLock(lockId);
      }).catch(() => undefined);
    };
  }, [collection, newsId, me, scopeIsCurrent]);

  return {
    status,
    holder,
    /** A colleague holding the lock while this screen only reads (no lock requested). */
    readerSees: watched,
    /** Editors (news.edit_any) may take a story over from a colleague. */
    takeOver: () => acquireRef.current(true),
  };
}
