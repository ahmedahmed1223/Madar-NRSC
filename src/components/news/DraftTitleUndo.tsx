import { useEffect, useRef, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import type { NewsItem } from '../../types';
import type { EntityRow } from '../../shared/collections';

interface DraftTitleUndoProps {
  newsId: string;
  userId: string;
  title: string;
  hasUnsavedChanges: boolean;
  onApplied: (news: NewsItem) => void;
}

type Preview = {
  newsId: string;
  currentTitle: string;
  previousTitle: string;
  expectedRevision: number;
  sourceRevision: number;
  expiresAt: string;
};

const action = 'inline-flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-blue-600 disabled:opacity-50';

export function DraftTitleUndo({ newsId, userId, title, hasUnsavedChanges, onApplied }: DraftTitleUndoProps) {
  const [review, setReview] = useState<{ preview: Preview; requestId: string; dbId: string } | null>(null);
  const [busy, setBusy] = useState<'preview' | 'apply' | null>(null);
  const [message, setMessage] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const active = useRef(false);
  const unsaved = useRef(hasUnsavedChanges);
  unsaved.current = hasUnsavedChanges;
  useEffect(() => {
    active.current = true;
    return () => { active.current = false; };
  }, []);
  const dbId = dataStore.workspaceDatabase(userId);
  const endpoint = '/api/v1/news/' + encodeURIComponent(newsId);
  const isCurrent = (id: string) => active.current && dataStore.workspaceDatabase(userId) === id;

  const inspect = async () => {
    if (hasUnsavedChanges || !dbId || busy) return;
    setBusy('preview');
    setMessage('');
    try {
      const { data } = await apiFetch<{ data: Preview }>(endpoint + '/preview-draft-title-undo', {
        method: 'POST', cache: 'no-store', json: { scope: { userId, dbId } },
      });
      if (!isCurrent(dbId)) return;
      if (data.newsId !== newsId || data.currentTitle !== title) {
        setMessage('تغيّر عنوان المسودة. افتح النسخة المحفوظة وراجعها من جديد.');
        return;
      }
      setReview({ preview: data, dbId, requestId: crypto.randomUUID() });
    } catch (error) {
      if (isCurrent(dbId)) setMessage(error instanceof Error ? error.message : 'تعذّرت مراجعة العنوان السابق.');
    } finally {
      setBusy(null);
    }
  };

  const apply = async () => {
    if (hasUnsavedChanges || busy || !review || !isCurrent(review.dbId) || review.preview.currentTitle !== title) return;
    setBusy('apply');
    setMessage('');
    try {
      const { data, row } = await apiFetch<{ data: { newsId: string; revision: number }; row?: EntityRow }>(endpoint + '/undo-draft-title', {
        method: 'POST', cache: 'no-store', json: {
          scope: { userId, dbId: review.dbId }, requestId: review.requestId,
          expectedRevision: review.preview.expectedRevision, sourceRevision: review.preview.sourceRevision,
        },
      });
      if (!isCurrent(review.dbId)) return;
      setReview(null);
      setConfirmed(true);
      if (!unsaved.current && row?.c === 'news' && row.id === newsId && data.newsId === newsId && row.v >= data.revision) {
        dataStore.mergeSearchRows([row]);
        onApplied(row.d);
      }
      else setMessage('حُفظت الاستعادة على الخادم. أعد فتح الخبر لعرض نسخته الحالية.');
    } catch (error) {
      if (isCurrent(review.dbId)) {
        if (error instanceof ApiError && [401, 403, 404, 409].includes(error.status)) setReview(null);
        setMessage(error instanceof Error ? error.message : 'تعذّر تأكيد الاستعادة. أعد المحاولة للتحقق من الحفظ.');
      }
    } finally {
      setBusy(null);
    }
  };

  return (
    <section aria-label="استعادة عنوان المسودة" className="mb-4 space-y-3 border-b border-slate-200 pb-4">
      {!review && !confirmed && <button
        type="button" disabled={hasUnsavedChanges || !dbId || !!busy}
        className={action + ' text-blue-700 hover:bg-blue-50'} onClick={() => void inspect()}
      >
        <RotateCcw className="size-4 shrink-0" aria-hidden="true" />
        {busy === 'preview' ? 'جارٍ التحقق من العنوان…' : 'مراجعة استعادة العنوان'}
      </button>}
      {hasUnsavedChanges && <p className="text-sm text-slate-600">احفظ تغييراتك قبل مراجعة استعادة العنوان.</p>}
      {review && <>
        <dl className="grid gap-3 rounded-lg bg-slate-50 p-3 sm:grid-cols-2">
          <div className="min-w-0"><dt className="text-xs font-semibold text-slate-600">العنوان الحالي</dt><dd className="mt-1 break-words text-sm text-slate-900">{review.preview.currentTitle}</dd></div>
          <div className="min-w-0"><dt className="text-xs font-semibold text-slate-600">العنوان السابق</dt><dd className="mt-1 break-words text-sm text-slate-900">{review.preview.previousTitle}</dd></div>
        </dl>
        <p className="text-sm text-slate-600">متاحة حتى <time dateTime={review.preview.expiresAt}>{new Date(review.preview.expiresAt).toLocaleString(appLocale(), { ...zoneOptions(), dateStyle: 'short', timeStyle: 'short' })}</time>. تُسجّل الاستعادة كنسخة جديدة.</p>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={!!busy || hasUnsavedChanges || title !== review.preview.currentTitle}
            className={action + ' bg-blue-700 text-white hover:bg-blue-800'} onClick={() => void apply()}>
            {busy === 'apply' ? 'جارٍ تأكيد الاستعادة…' : 'تأكيد استعادة العنوان'}
          </button>
          <button type="button" disabled={!!busy} className={action + ' text-slate-800 hover:bg-slate-100'}
            onClick={() => { setReview(null); setMessage(''); }}>إلغاء المراجعة</button>
        </div>
      </>}
      {message && <p role="status" className="break-words text-sm text-slate-800">{message}</p>}
    </section>
  );
}
