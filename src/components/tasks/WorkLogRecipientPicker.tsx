import { useEffect, useState } from 'react';
import { apiFetch } from '../../services/http';

export interface WorkLogRecipient {
  id: string;
  name: string;
  departmentName: string;
  stationName?: string;
}

export function WorkLogRecipientPicker({ selected, onSelect, disabled }: {
  selected: WorkLogRecipient | null;
  onSelect: (recipient: WorkLogRecipient) => void;
  disabled: boolean;
}) {
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ rows: WorkLogRecipient[]; query: string }>();
  const [error, setError] = useState('');
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    const timer = window.setTimeout(() => {
      void apiFetch<{ rows: WorkLogRecipient[] }>('/api/v1/work-log/recipients?' + new URLSearchParams({ q: query.trim() }),
        { signal: controller.signal, cache: 'no-store' })
        .then(value => { if (!controller.signal.aborted) setResult({ rows: value.rows, query }); })
        .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query]);
  const rows = result?.query === query ? result.rows : [];
  const options = selected && !rows.some(item => item.id === selected.id) ? [selected, ...rows] : rows;
  return <div className="grid min-w-0 gap-3 sm:grid-cols-2">
    <label htmlFor="work-log-recipient-search" className="grid min-w-0 gap-1 font-semibold">ابحث عن موظف
      <input id="work-log-recipient-search" type="search" maxLength={120} value={query}
        onKeyDown={event => { if (event.key === 'Enter' && !event.nativeEvent.isComposing) event.preventDefault(); }}
        onChange={event => setQuery(event.target.value)} disabled={disabled}
        className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3" />
    </label>
    <label htmlFor="work-log-recipient-select" className="grid min-w-0 gap-1 font-semibold">الموظف
      <select id="work-log-recipient-select" value={selected?.id ?? ''} disabled={disabled}
        onChange={event => { const item = options.find(row => row.id === event.target.value); if (item) onSelect(item); }}
        className="min-h-11 w-full min-w-0 rounded-lg border border-slate-300 bg-white px-3">
        <option value="" disabled>اختر موظفًا</option>
        {options.map(item => <option key={item.id} value={item.id}>
          {[item.name, item.departmentName, item.stationName].filter(Boolean).join(' · ')}
        </option>)}
      </select>
    </label>
    {error && <p role="alert" className="text-rose-700 sm:col-span-2">{error}</p>}
    {!error && result?.query !== query && <p role="status" className="text-slate-600 sm:col-span-2">جارٍ تحميل الموظفين…</p>}
    {!error && result?.query === query && !rows.length && <p role="status" className="text-slate-600 sm:col-span-2">لا توجد نتائج ضمن نطاقك.</p>}
  </div>;
}
