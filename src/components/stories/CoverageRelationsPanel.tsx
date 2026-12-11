import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { COVERAGE_RELATION_LABEL, type CoverageRelation, type CoverageRelations, type CoverageRelationSuggestion } from '../../shared/coverageRelations';

interface Props {
  storyId: string;
  userId: string;
  onOpenCoverage?: (id: string) => void;
}

const subscribeWorkspace = (notify: () => void) => dataStore.subscribe(notify);
const secondary = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';

export function CoverageRelationsPanel(props: Props) {
  const entry = useSyncExternalStore(subscribeWorkspace, () => dataStore.workspaceEntryScope(props.userId), () => null);
  return entry ? <CoverageRelationReview key={JSON.stringify([entry, props.storyId])} entry={entry} {...props} />
    : <p className="text-xs text-slate-600">اتصل بمدار لفحص علاقات التغطية.</p>;
}

function CoverageRelationReview({ storyId, userId, entry, onOpenCoverage }: Props & { entry: string }) {
  const [review, setReview] = useState<CoverageRelations | null>(null);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');
  const request = useRef<AbortController | null>(null);
  const inspectButton = useRef<HTMLButtonElement>(null);
  const url = '/api/v1/stories/' + encodeURIComponent(storyId) + '/relationships';

  useEffect(() => {
    const cancel = () => {
      request.current?.abort();
      request.current = null;
    };
    const unsubscribe = dataStore.subscribe(event => {
      if (event.type !== 'data-changed' || !event.collections.some(name =>
        name === 'stories' || name === 'settings' || name === 'roles' || name === 'users')) return;
      cancel();
      setReview(null);
      setBusy(false);
      setNotice('');
      setError('');
    });
    return () => { unsubscribe(); cancel(); };
  }, []);

  async function run<T>(send: (signal: AbortSignal) => Promise<{ data: T }>, apply: (data: T) => void) {
    if (request.current || dataStore.workspaceEntryScope(userId) !== entry) return;
    const controller = new AbortController();
    request.current = controller;
    const current = () => request.current === controller && !controller.signal.aborted &&
      dataStore.workspaceEntryScope(userId) === entry;
    setBusy(true);
    setNotice('');
    setError('');
    try {
      const { data } = await send(controller.signal);
      if (current()) apply(data);
    } catch (failure) {
      if (!current()) return;
      setReview(null);
      setError(failure instanceof ApiError ? failure.message : 'تعذّر تأكيد النتيجة. أعد فحص العلاقات.');
    } finally {
      if (current()) {
        request.current = null;
        setBusy(false);
      }
    }
  }

  const inspect = () => void run(signal => apiFetch<{ data: CoverageRelations }>(url, { signal }), data => {
    if (data.storyId === storyId && data.scope.userId === userId && data.scope.dbId === dataStore.workspaceDatabase(userId)) {
      setReview(data);
    }
  });

  const confirm = (candidate: CoverageRelationSuggestion) => {
    if (!review?.canConfirm || !review.suggestions.includes(candidate)) return;
    const { scope, sourceVersion } = review;
    if (scope.userId !== userId || scope.dbId !== dataStore.workspaceDatabase(userId)) return;
    void run(signal => apiFetch<{ data: CoverageRelation }>(url, {
      method: 'POST', signal, json: { scope, sourceVersion, targetId: candidate.storyId, targetVersion: candidate.version },
    }), data => {
      setReview(current => current && ({
        ...current,
        saved: [...current.saved, data],
        suggestions: current.suggestions.filter(item => item.storyId !== data.storyId),
      }));
      setNotice('اعتُمدت العلاقة بين التغطيتين.');
      requestAnimationFrame(() => inspectButton.current?.focus());
    });
  };

  const dismiss = (candidate: CoverageRelationSuggestion) => {
    setReview(current => current && ({
      ...current, suggestions: current.suggestions.filter(item => item.storyId !== candidate.storyId),
    }));
    setNotice('رُفض الاقتراح في هذه المراجعة.');
    inspectButton.current?.focus();
  };

  const title = (relation: CoverageRelation) => onOpenCoverage
    ? <button type="button" className="min-h-11 text-start font-bold text-blue-700 hover:underline wrap-anywhere" onClick={() => onOpenCoverage(relation.storyId)}>{relation.title}</button>
    : <p className="font-bold text-slate-800 wrap-anywhere">{relation.title}</p>;

  return <div className="space-y-3 text-xs">
    <button ref={inspectButton} type="button" disabled={busy} onClick={inspect} className={secondary}>فحص العلاقات</button>
    {busy && <p role="status" className="text-slate-700">جارٍ التحقق من العلاقات…</p>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {notice && <p role="status" className="text-slate-700">{notice}</p>}
    {review && <>
      {review.saved.length > 0 && <ul aria-label="علاقات معتمدة" className="divide-y divide-slate-200">
        {review.saved.map(relation => <li key={relation.storyId} className="space-y-1 py-2">
          {title(relation)}
          <p className="text-slate-700 wrap-anywhere">{COVERAGE_RELATION_LABEL} · الكلمات المشتركة عند الاعتماد: {relation.keywords.join('، ')}</p>
        </li>)}
      </ul>}
      {review.suggestions.length > 0 && <ul aria-label="اقتراحات العلاقات" className="divide-y divide-slate-200">
        {review.suggestions.map(candidate => <li key={candidate.storyId} className="space-y-2 py-2">
          {title(candidate)}
          <p className="text-slate-700">{COVERAGE_RELATION_LABEL}</p>
          <p className="text-slate-700 wrap-anywhere">الكلمات المفتاحية المشتركة: {candidate.keywords.join('، ')}</p>
          {review.canConfirm && <div className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => confirm(candidate)} disabled={busy}
              className="min-h-11 rounded-lg bg-blue-600 px-3 font-bold text-white hover:bg-blue-700 disabled:opacity-50">اعتماد العلاقة</button>
            <button type="button" onClick={() => dismiss(candidate)} disabled={busy} className={secondary}>رفض الاقتراح</button>
          </div>}
        </li>)}
      </ul>}
      {!review.suggestions.length && !notice && <p role="status" className="text-slate-600">لا توجد أدلة كافية لاقتراح علاقة جديدة.</p>}
    </>}
  </div>;
}
