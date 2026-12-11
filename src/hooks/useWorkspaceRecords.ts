import { useEffect, useRef, useState } from 'react';
import { authClient } from '../services/authClient';
import { dataStore } from '../services/dataStore';
import { ApiError } from '../services/http';
import {
  isWorkspaceRecord, MAX_WORKSPACE_RECORDS, readWorkspaceRecords, workspaceRecordKey,
  workspaceRecordKinds, workspaceRecordsStorageKey, type WorkspaceRecord,
} from '../services/workspaceRecords';

const NO_RECORDS: WorkspaceRecord[] = [];
type Snapshot = { scope: string | null; records: WorkspaceRecord[] };
type Titles = { snapshot: Snapshot; names: ReadonlyMap<string, string> };

export function useWorkspaceRecords(userId: string, database: string | null) {
  const scope = dataStore.workspaceEntryScope(userId);
  const key = database ? workspaceRecordsStorageKey(database, userId) : null;
  const [snapshot, setSnapshot] = useState<Snapshot>(() => ({ scope, records: scope && key ? readWorkspaceRecords(key) : [] }));
  const currentSnapshot = useRef(snapshot);
  const [titles, setTitles] = useState<Titles>();
  const opening = useRef<AbortController | null>(null);
  const session = authClient.getSession();
  const isCurrent = () => !!session && session.user.id === userId && authClient.getSession() === session &&
    !!scope && dataStore.workspaceEntryScope(userId) === scope;
  const records = snapshot.scope === scope && session?.user.id === userId ? snapshot.records : NO_RECORDS;

  useEffect(() => {
    if (currentSnapshot.current.scope === scope) return;
    const next = { scope, records: scope && key ? readWorkspaceRecords(key) : [] };
    currentSnapshot.current = next;
    setSnapshot(next);
  }, [scope, key]);

  useEffect(() => {
    if (!key || !scope || !records.length) return;
    const watched = new Set<string>(['users', 'roles', 'settings', ...records.map(ref => workspaceRecordKinds[ref.kind].collection)]);
    let request: AbortController | null = null;
    const refresh = () => {
      request?.abort();
      setTitles(undefined);
      if (!isCurrent() || !dataStore.syncState().browserOnline || document.hidden) return;
      const active = new AbortController();
      request = active;
      const signal = AbortSignal.any([active.signal, AbortSignal.timeout(6_000)]);
      void Promise.all(records.map(async ref => {
        const title = await dataStore.readWorkspaceRecord(userId, ref, signal).catch(() => null);
        return [workspaceRecordKey(ref), title] as const;
      })).then(checked => {
        if (request !== active || active.signal.aborted || !isCurrent()) return;
        setTitles({ snapshot, names: new Map(checked.filter((entry): entry is readonly [string, string] => entry[1] !== null)) });
      });
    };
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'storage-warning' || event.type === 'server-revision' ||
          (event.type === 'data-changed' && event.collections.some(name => watched.has(name)))) refresh();
    });
    window.addEventListener('offline', refresh);
    window.addEventListener('online', refresh);
    document.addEventListener('visibilitychange', refresh);
    const interval = window.setInterval(refresh, 30_000);
    refresh();
    return () => {
      request?.abort();
      unsubscribe();
      window.removeEventListener('offline', refresh);
      window.removeEventListener('online', refresh);
      document.removeEventListener('visibilitychange', refresh);
      window.clearInterval(interval);
    };
    // The snapshot and entry scope bind every in-flight read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, scope, session, records, snapshot, userId]);

  const cancelOpen = () => {
    opening.current?.abort();
    opening.current = null;
  };
  useEffect(() => () => { opening.current?.abort(); }, [scope, session]);

  const change = (next: WorkspaceRecord[]) => {
    if (!key || !isCurrent() || currentSnapshot.current.scope !== scope) return false;
    const updated = { scope, records: next };
    currentSnapshot.current = updated;
    try { localStorage.setItem(key, JSON.stringify(next)); } catch { /* retain the current session's tabs */ }
    setSnapshot(updated);
    return true;
  };
  const remember = (ref: WorkspaceRecord) => {
    if (!isWorkspaceRecord(ref) || !isCurrent()) return;
    const old = currentSnapshot.current.records;
    const id = workspaceRecordKey(ref);
    if (old.length < MAX_WORKSPACE_RECORDS && !old.some(item => workspaceRecordKey(item) === id)) change([...old, ref]);
  };
  const close = (ref: WorkspaceRecord) => {
    const id = workspaceRecordKey(ref);
    cancelOpen();
    return change(currentSnapshot.current.records.filter(item => workspaceRecordKey(item) !== id));
  };
  const open = async (ref: WorkspaceRecord, stillHere: () => boolean, onOpen: () => void) => {
    if (!isCurrent() || !dataStore.syncState().browserOnline) return 'unverified';
    cancelOpen();
    const active = new AbortController();
    opening.current = active;
    const signal = AbortSignal.any([active.signal, AbortSignal.timeout(6_000)]);
    const selected = () => opening.current === active && !active.signal.aborted && isCurrent() && stillHere();
    try {
      const title = await dataStore.readWorkspaceRecord(userId, ref, signal, true);
      if (!selected()) return 'cancelled';
      if (!title) return signal.aborted ? 'unverified' : 'unavailable';
      onOpen();
      return 'opened';
    } catch (error) {
      if (!selected()) return 'cancelled';
      return error instanceof ApiError && [403, 404].includes(error.status) ? 'unavailable' : 'unverified';
    } finally {
      if (opening.current === active) opening.current = null;
    }
  };
  return { records, remember, close, open, cancelOpen, names: isCurrent() && titles?.snapshot === snapshot ? titles.names : undefined };
}
