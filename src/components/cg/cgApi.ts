import { useCallback, useEffect, useRef, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';

export const cgModules = [
  { id: 'urgent', label: 'العواجل' },
  { id: 'bulletins', label: 'الموجز' },
  { id: 'ticker', label: 'شريط الأخبار' },
] as const;
export type CgModule = typeof cgModules[number]['id'];
export interface CgStation {
  id: string;
  name: string;
  configured: boolean;
  allowAir: boolean;
  modules: CgModule[];
  identityMode?: 'service' | 'linked';
  captureEnabled?: boolean;
  canReadHistory?: boolean;
}
export interface CgIndex {
  stations: CgStation[];
  canConfigure: boolean;
  canEdit: boolean;
  canAir: boolean;
  canCapture?: boolean;
  externalSubject?: string;
}

type BridgeScope = 'none' | 'read' | 'edit' | 'air';
export interface CgIdentity {
  username: string;
  subject: string;
  permissions: Partial<Record<CgModule, BridgeScope>> & { capture?: boolean };
  airEnabled: boolean;
}

export interface CgWorkCounting {
  mode: 'automatic' | 'manual';
  urgentThreshold: number;
  tickerCounts: boolean;
  bulletinCounts?: boolean;
}
export const defaultCgWorkCounting: CgWorkCounting = { mode: 'automatic', urgentThreshold: 1, tickerCounts: true, bulletinCounts: true };
export interface CgSettings {
  url: string;
  hasToken: boolean;
  workCounting?: CgWorkCounting;
  allowAir: boolean;
  modules: CgModule[];
  identityMode?: 'service' | 'linked';
  captureEnabled?: boolean;
}
export interface CgPanelProps {
  station: CgStation;
  canEdit: boolean;
  canAir: boolean;
  onConnection?: (status: CgConnection) => void;
}

export interface CgConnection { url: string; checkedAt?: number; error?: string }

export const bridgePath = (stationId: string, path: string) => '/api/v1/cg/' + encodeURIComponent(stationId) + path;

export function cgCommand<T>(stationId: string, path: string, data?: object | FormData, method = 'POST') {
  return apiFetch<T>(bridgePath(stationId, path), {
    method,
    ...(data instanceof FormData ? { body: data } : { json: data }),
  });
}

export function useCgQuery<T>(url: string | null, interval = 0, onConnection?: (status: CgConnection) => void, monitor?: 'urgent') {
  const [snapshot, setSnapshot] = useState<{ url: string; data: T; checkedAt: number }>();
  const [problem, setProblem] = useState<{ url: string; message: string }>();
  const request = useRef<AbortController | null>(null);
  const activeUrl = useRef(url);
  useEffect(() => { activeUrl.current = url; }, [url]);
  const read = useCallback(async (poll: boolean) => {
    if (!url || activeUrl.current !== url) return false;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await apiFetch<T>(url, { signal: controller.signal, cache: 'no-store',
        ...(poll && monitor && { headers: { 'X-Madar-Monitor': monitor } }) });
      if (controller.signal.aborted) return false;
      setSnapshot({ url, data, checkedAt: Date.now() });
      setProblem(undefined);
      return true;
    } catch (error) {
      if (!controller.signal.aborted) {
        if (error instanceof ApiError && [401, 403, 424].includes(error.status)) setSnapshot(undefined);
        setProblem({ url, message: error instanceof Error ? error.message : 'تعذّر الاتصال بالجسر.' });
      }
      return false;
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [url, monitor]);
  // A refresh requested by an operator or an action must always go to the bridge.
  const refresh = useCallback(() => read(false), [read]);
  useEffect(() => {
    if (!url) return;
    let cancelled = false;
    let timer: number | undefined;
    let retryDelay = interval;
    const schedule = () => {
      window.clearTimeout(timer);
      if (!cancelled && interval && !document.hidden) timer = window.setTimeout(tick, retryDelay);
    };
    const tick = async () => {
      if (cancelled || document.hidden) return;
      if (request.current) { schedule(); return; }
      const ok = await read(true);
      retryDelay = ok ? interval : Math.min(retryDelay * 2, 30_000);
      schedule();
    };
    const visible = () => {
      window.clearTimeout(timer);
      if (!document.hidden) { retryDelay = interval; void tick(); }
    };
    void tick();
    document.addEventListener('visibilitychange', visible);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      document.removeEventListener('visibilitychange', visible);
      request.current?.abort();
      request.current = null;
    };
  }, [read, interval, url]);
  const data = url === snapshot?.url ? snapshot.data : undefined;
  const error = url === problem?.url ? problem.message : undefined;
  const checkedAt = url === snapshot?.url ? snapshot.checkedAt : undefined;
  useEffect(() => {
    if (url && (checkedAt || error)) onConnection?.({ url, checkedAt, error });
  }, [url, checkedAt, error, onConnection]);
  const adopt = useCallback((data: T) => {
    if (!url || activeUrl.current !== url) return;
    request.current?.abort();
    request.current = null;
    setSnapshot({ url, data, checkedAt: Date.now() });
    setProblem(undefined);
  }, [url]);
  return { data, error, checkedAt, pending: Boolean(url && !data && !error), refresh, adopt };
}

export function useCgCommand() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = useCallback(async <T,>(operation: () => Promise<T>): Promise<T | undefined> => {
    if (locked.current) return undefined;
    locked.current = true;
    setBusy(true);
    setError('');
    try {
      return await operation();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'تعذّر إتمام العملية.');
      return undefined;
    } finally {
      locked.current = false;
      setBusy(false);
    }
  }, []);
  return { busy, error, run, clearError: () => setError('') };
}

export interface CgField { name: string; label: string; required?: boolean; maxLength?: number; kind?: string }
export interface CgUrgentTimingValue { intervalSeconds: number; repeats: number; mode: string }
export interface CgItem { id?: string; title: string; state: string; values?: Record<string, string>; enabled?: boolean; position?: number; rows?: number; timing?: CgUrgentTimingValue }
export interface CgPage { items: CgItem[]; page: number; pageCount: number; total: number; collectionTotal?: number; revision?: number; fields?: CgField[]; canInsert?: boolean }

export function cgPagePath(path: string, page: number, search?: string) {
  const query = new URLSearchParams({ page: String(page) });
  if (search?.trim()) query.set('search', search.trim());
  return path + '?' + query;
}
