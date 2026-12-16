import { useEffect, useReducer } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { AttachmentsPanel } from '../media/AttachmentsPanel';
import { orderedUpdates } from '../../shared/comments';

export function FieldUpdates({ newsId }: { newsId: string }) {
  const [, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => dataStore.subscribe(event => {
    if ((event.type === 'data-changed' && event.collections.includes('comments')) ||
        (event.type === 'write-confirmation' && event.collection === 'comments')) refresh();
  }), []);
  const updates = orderedUpdates(apiService.getComments({ kind: 'news', id: newsId }));
  const key = 'field-seen:' + apiService.getCurrentUser().id + ':' + newsId + ':';
  const unread = (id: string) => {
    try { return !localStorage.getItem(key + id); } catch { return true; }
  };
  if (!updates.length) return null;
  return <details className="basis-full border-t border-slate-200 pt-1">
    <summary className="cursor-pointer py-2 font-bold text-blue-700">تحديثات المراسل ({updates.length}){updates.some(c => c.fieldUpdate?.correction && unread(c.id)) && ' · تصحيح غير مقروء'}</summary>
    <ol className="max-h-72 space-y-2 overflow-y-auto" aria-label="تحديثات المراسل">
      {updates.map((c, index) => <li key={c.id} className="border-s-2 border-blue-300 ps-3 wrap-anywhere">
        {index + 1} · {c.fieldUpdate?.correction && <strong>تصحيح · </strong>}
        {c.fieldUpdate?.correction && unread(c.id) && <button type="button" className="min-h-11 text-blue-700" onClick={() => {
          try { localStorage.setItem(key + c.id, '1'); refresh(); } catch { /* Private browser. */ }
        }}>تعليم كمقروء</button>}
        <strong>{c.fieldUpdate!.title}</strong>
        <div className="text-slate-600">{c.authorName} · {c.fieldUpdate!.locationName}
          {c.fieldUpdate?.eventAt && ' · الميدان ' + new Date(c.fieldUpdate.eventAt).toLocaleString(appLocale(), zoneOptions())}
          {!dataStore.hasPendingWrite('comments', c.id) && ' · الوصول '}<time dateTime={c.createdAt}>
          {new Date(c.createdAt).toLocaleString(appLocale(), zoneOptions())}
        </time>{dataStore.hasPendingWrite('comments', c.id) && ' · بانتظار التأكيد'}</div>
        <p className="whitespace-pre-wrap text-sm leading-6" dir="auto">{c.text}</p>
        {!!c.fieldUpdate!.mediaIds.length && <AttachmentsPanel readOnly currentUser={apiService.getCurrentUser()}
          mediaIds={c.fieldUpdate!.mediaIds} onChange={() => {}} title="مرفقات التحديث" />}
      </li>)}
    </ol>
  </details>;
}
