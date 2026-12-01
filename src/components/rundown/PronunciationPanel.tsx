import React, { useState } from 'react';
import { matchesQuery } from '../../shared/search';
import type { PronunciationNote } from '../../shared/pronunciation';

export function PronunciationPanel({ notes, preparedAt, floating = false, dark = false }: { notes: PronunciationNote[]; preparedAt?: string; floating?: boolean; dark?: boolean }) {
  const [query, setQuery] = useState('');
  const surface = dark ? 'text-zinc-100 bg-zinc-900 border-zinc-700' : 'text-slate-800 bg-white border-slate-300';
  const inputCls = dark ? 'border-zinc-700 bg-zinc-950 text-zinc-100' : 'border-slate-300 bg-white';
  const mutedCls = dark ? 'text-zinc-400' : 'text-slate-500';
  const dividerCls = dark ? 'divide-zinc-800' : 'divide-slate-200';
  return <details aria-label="مراجع النطق" className={`pronunciation-panel text-sm border rounded p-2 ${surface} ${floating ? 'absolute top-16 end-3 z-[60] w-72 max-w-[calc(100%-1.5rem)] shadow-lg' : dark ? 'my-1' : 'my-3'}`}>
    <summary className="cursor-pointer min-h-11 flex items-center font-semibold">مراجع النطق ({notes.length})</summary>
    <div className="max-h-64 overflow-auto space-y-2" style={{ maxHeight: '16rem', overflow: 'auto' }}>
      {preparedAt && <p className={`text-xs ${mutedCls}`}>نسخة مرجعية وقت تجهيز الحلقة: {new Date(preparedAt).toLocaleString('ar')}</p>}
      <input aria-label="البحث في مراجع النطق" type="search" value={query} onChange={e => setQuery(e.target.value)} className={`w-full min-h-11 border rounded px-2 ${inputCls}`} />
      {!notes.length && <p>لا توجد أسماء مطابقة في النص الحالي.</p>}
      <ul className={`divide-y ${dividerCls}`}>{notes.filter(n => matchesQuery(query, n.term, n.pronunciation, n.note)).map(n => <li key={n.term} className="py-2 break-words"><strong>{n.term}</strong><p>{n.pronunciation}</p>{n.note && <p className={`text-xs ${mutedCls}`}>{n.note}</p>}</li>)}</ul>
    </div>
  </details>;
}
