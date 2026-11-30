import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../services/http';

export const cgModules = [
  { id: 'urgent', label: 'العواجل' },
  { id: 'bulletins', label: 'الموجز' },
  { id: 'ticker', label: 'الشريط' },
] as const;
export type CgModule = typeof cgModules[number]['id'];
export interface CgStation {
  id: string;
  name: string;
  configured: boolean;
  allowAir: boolean;
  modules: CgModule[];
}
export interface CgIndex {
  stations: CgStation[];
  canConfigure: boolean;
  canEdit: boolean;
  canAir: boolean;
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
}
export interface CgPanelProps {
  station: CgStation;
  canEdit: boolean;
  canAir: boolean;
}

export const bridgePath = (stationId: string, path: string) => '/api/v1/cg/' + encodeURIComponent(stationId) + path;

export function cgCommand<T>(stationId: string, path: string, data?: object | FormData, method = 'POST') {
  return apiFetch<T>(bridgePath(stationId, path), {
    method,
    ...(data instanceof FormData ? { body: data } : { json: data }),
  });
}

export function useCgQuery<T>(url: string | null, interval = 0) {
  const [snapshot, setSnapshot] = useState<{ url: string; data: T }>();
  const [problem, setProblem] = useState<{ url: string; message: string }>();
  const request = useRef<AbortController | null>(null);
  const refresh = useCallback(async () => {
    if (!url) return false;
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    try {
      const data = await apiFetch<T>(url, { signal: controller.signal, cache: 'no-store' });
      if (controller.signal.aborted) return false;
      setSnapshot({ url, data });
      setProblem(undefined);
      return true;
    } catch (error) {
      if (!controller.signal.aborted) setProblem({ url, message: error instanceof Error ? error.message : 'تعذّر الاتصال بالجسر.' });
      return false;
    } finally {
      if (request.current === controller) request.current = null;
    }
  }, [url]);
  useEffect(() => {
    void refresh();
    const timer = url && interval ? window.setInterval(() => { if (!request.current) void refresh(); }, interval) : undefined;
    return () => { window.clearInterval(timer); request.current?.abort(); };
  }, [refresh, interval, url]);
  const data = url === snapshot?.url ? snapshot.data : undefined;
  const error = url === problem?.url ? problem.message : undefined;
  return { data, error, pending: Boolean(url && !data && !error), refresh };
}

export function useCgCommand() {
  const locked = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const run = async <T,>(operation: () => Promise<T>): Promise<T | undefined> => {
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
  };
  return { busy, error, run, clearError: () => setError('') };
}

export interface CgField { name: string; label: string; required?: boolean; maxLength?: number; kind?: string }
export interface CgUrgentTimingValue { intervalSeconds: number; repeats: number; mode: string }
export interface CgItem { id?: string; title: string; state: string; values?: Record<string, string>; enabled?: boolean; position?: number; rows?: number; timing?: CgUrgentTimingValue }
export interface CgPage { items: CgItem[]; page: number; pageCount: number; total: number; collectionTotal?: number; revision?: number; fields?: CgField[] }

export function cgPagePath(path: string, page: number, search?: string) {
  const query = new URLSearchParams({ page: String(page) });
  if (search?.trim()) query.set('search', search.trim());
  return path + '?' + query;
}
