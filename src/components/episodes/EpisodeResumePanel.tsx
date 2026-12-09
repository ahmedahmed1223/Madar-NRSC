import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Eye, X } from 'lucide-react';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { episodeResumeKey, readSavedEpisode, saveEpisodeReference, scopedEpisodeSummary, type EpisodeResumeSummary } from '../../services/episodeResume';
import { arabicDate } from '../../shared/dates';
import type { User } from '../../types';
import { EPISODE_STATUS_INFO } from './episodeDetails';

type Preview = { key: string; id: string; loading?: boolean; summary?: EpisodeResumeSummary; message?: string };
const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(event => {
  if (event.type === 'sync-status' || event.type === 'storage-warning' || event.type === 'server-revision') notify();
});

export function useEpisodeResume(user: User, allowed: boolean) {
  const dbId = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceDatabase(user.id), () => null);
  const key = allowed ? episodeResumeKey(user.id, dbId, user.stationId) : null;
  const currentKey = useRef(key);
  currentKey.current = key;
  const request = useRef<AbortController | null>(null);
  const [state, setState] = useState<Preview | null>(null);
  const [, refresh] = useState(0);
  const reference = readSavedEpisode(key);
  const preview = state?.key === key && state.id === reference ? state : null;

  useEffect(() => {
    const dismiss = () => {
      request.current?.abort();
      request.current = null;
      setState(null);
    };
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type === 'server-revision' || event.type === 'storage-warning' ||
          (event.type === 'sync-status' && event.browserOnline === false)) dismiss();
    });
    const syncTab = (event: StorageEvent) => {
      if (event.key === key || event.key === null) { dismiss(); refresh(version => version + 1); }
    };
    const onVisibility = () => { if (document.hidden) dismiss(); };
    window.addEventListener('storage', syncTab);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      request.current?.abort();
      request.current = null;
      unsubscribe();
      window.removeEventListener('storage', syncTab);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [key]);

  useEffect(() => {
    if (!preview?.summary) return;
    const timer = window.setTimeout(() => setState(current => current === preview ? null : current), 30_000);
    return () => window.clearTimeout(timer);
  }, [preview]);

  const changeReference = (id: string | null) => {
    if (!key || currentKey.current !== key || dataStore.workspaceDatabase(user.id) !== dbId ||
        !saveEpisodeReference(key, id)) return false;
    request.current?.abort();
    request.current = null;
    setState(null);
    refresh(version => version + 1);
    return true;
  };

  const open = async () => {
    if (!reference || !key || !dbId || request.current) return;
    const pending = new AbortController();
    if (!dataStore.syncState().browserOnline) {
      setState({ key, id: reference, message: 'اتصل بالإنترنت للتحقق من إمكانية عرض الحلقة.' });
      return;
    }
    request.current = pending;
    setState({ key, id: reference, loading: true });
    const stillCurrent = () => !pending.signal.aborted && request.current === pending && currentKey.current === key &&
      dataStore.workspaceDatabase(user.id) === dbId && dataStore.syncState().browserOnline && readSavedEpisode(key) === reference;
    const notAvailable = () => {
      saveEpisodeReference(key, null);
      setState({ key, id: '', message: 'الحلقة المحفوظة لم تعد متاحة.' });
      refresh(version => version + 1);
    };
    try {
      const scope = { userId: user.id, dbId };
      const result = await apiFetch<Parameters<typeof scopedEpisodeSummary>[0]>('/api/v1/data/references', {
        method: 'POST', json: { collection: 'episodes', ids: [reference], scope }, signal: pending.signal, cache: 'no-store',
      });
      if (!stillCurrent()) return;
      const summary = scopedEpisodeSummary(result, scope, reference);
      if (!summary) notAvailable();
      else setState({ key, id: reference, summary });
    } catch (error) {
      if (!stillCurrent()) return;
      if (error instanceof ApiError && [403, 404, 409].includes(error.status)) notAvailable();
      else setState({ key, id: reference, message: 'تعذّر التحقق الآن. حاول مرة أخرى.' });
    } finally {
      if (request.current === pending) request.current = null;
    }
  };
  return { available: !!key, reference, preview, open, changeReference,
    unavailable: !!key && !reference && state?.key === key && state.id === '' ? state.message : undefined };
}

export function EpisodeResumePanel({ resume }: { resume: ReturnType<typeof useEpisodeResume> }) {
  const { reference, preview, open, changeReference, unavailable } = resume;
  if (!reference) return unavailable ? <p role="status" className="text-sm text-slate-700">{unavailable}</p> : null;
  const summary = preview?.summary;
  const status = EPISODE_STATUS_INFO.find(item => item.id === summary?.status)?.label;
  return <section aria-label="متابعة الحلقة المحفوظة" className="space-y-2 rounded-xl border border-slate-200 bg-white p-3">
    <div className="flex flex-wrap items-center gap-2">
      <button type="button" disabled={preview?.loading} onClick={() => void open()}
        className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-blue-200 px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50 focus-visible:outline-2">
        <Eye size={16} aria-hidden="true" />عرض ملخص الحلقة المحفوظة
      </button>
      <button type="button" aria-label="إزالة الحلقة المحفوظة" onClick={() => changeReference(null)}
        className="grid min-h-11 min-w-11 place-items-center rounded-lg text-slate-600 hover:bg-slate-100 focus-visible:outline-2">
        <X size={17} aria-hidden="true" />
      </button>
    </div>
    {preview?.loading && <p role="status" className="text-sm text-slate-600">جارٍ التحقق من صلاحية عرض الحلقة…</p>}
    {preview?.message && <p role="status" className="text-sm text-slate-700">{preview.message}</p>}
    {summary && <div aria-live="polite" className="space-y-1 break-words text-sm text-slate-700">
      <h2 className="font-bold text-slate-900">{summary.title}</h2>
      <p>{[summary.programName, summary.broadcastDate ? arabicDate(summary.broadcastDate) : undefined, status].filter(Boolean).join(' · ')}</p>
    </div>}
  </section>;
}
