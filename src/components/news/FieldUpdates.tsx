import { useEffect, useReducer } from 'react';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import { appLocale, zoneOptions } from '../../shared/dateFormat';
import { AttachmentsPanel } from '../media/AttachmentsPanel';

export function FieldUpdates({ newsId }: { newsId: string }) {
  const [, refresh] = useReducer(n => n + 1, 0);
  useEffect(() => dataStore.subscribe(event => {
    if ((event.type === 'data-changed' && event.collections.includes('comments')) ||
        (event.type === 'write-confirmation' && event.collection === 'comments')) refresh();
  }), []);
  const updates = apiService.getComments({ kind: 'news', id: newsId }).filter(c => c.fieldUpdate);
  if (!updates.length) return null;
  return <details className="basis-full border-t border-slate-200 pt-1">
    <summary className="cursor-pointer py-2 font-bold text-blue-700">تحديثات المراسل ({updates.length})</summary>
    <ol className="max-h-72 space-y-2 overflow-y-auto" aria-label="تحديثات المراسل">
      {updates.map(c => <li key={c.id} className="border-s-2 border-blue-300 ps-3 wrap-anywhere">
        <strong>{c.fieldUpdate!.title}</strong>
        <div className="text-slate-600">{c.authorName} · {c.fieldUpdate!.locationName} <time dateTime={c.createdAt}>
          {new Date(c.createdAt).toLocaleString(appLocale(), zoneOptions())}
        </time>{dataStore.hasPendingWrite('comments', c.id) && ' · بانتظار التأكيد'}</div>
        <p className="whitespace-pre-wrap text-sm leading-6" dir="auto">{c.text}</p>
        {!!c.fieldUpdate!.mediaIds.length && <AttachmentsPanel readOnly currentUser={apiService.getCurrentUser()}
          mediaIds={c.fieldUpdate!.mediaIds} onChange={() => {}} title="مرفقات التحديث" />}
      </li>)}
    </ol>
  </details>;
}
