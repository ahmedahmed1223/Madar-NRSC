import { useEffect, useState } from 'react';
import { ApiError, apiFetch } from '../../services/http';
import { dataStore } from '../../services/dataStore';
import { SearchableSelect } from '../common/SearchableSelect';

export interface WorkLogRecipient {
  id: string;
  name: string;
  departmentName: string;
  stationName?: string;
}

export function workLogRecipientScope(account?: { id: string; stationId?: string; departmentId?: string } | null) {
  const dbId = account && dataStore.workspaceDatabase(account.id);
  return account && dbId ? 'madar:work-log:last-recipient:' +
    JSON.stringify([account.id, dbId, account.stationId ?? '', account.departmentId ?? '']) : null;
}

function readRecent(key: string | null) {
  if (!key) return null;
  try { return sessionStorage.getItem(key); } catch { return null; }
}

export function rememberWorkLogRecipient(key: string, id: string) {
  try { sessionStorage.setItem(key, id); } catch { /* An optional shortcut never affects a save. */ }
}

export function WorkLogRecipientPicker({ currentScope, online, selected, onSelect, disabled }: {
  currentScope: () => string | null;
  online: boolean;
  selected: WorkLogRecipient | null;
  onSelect: (recipient: WorkLogRecipient) => void | Promise<void>;
  disabled: boolean;
}) {
  const scope = currentScope();
  const [query, setQuery] = useState('');
  const [result, setResult] = useState<{ rows: WorkLogRecipient[]; query: string; scope: string | null; generation: number }>();
  const [verified, setVerified] = useState<{ recipient: WorkLogRecipient; scope: string; generation: number }>();
  const [generation, setGeneration] = useState(0);
  const [error, setError] = useState('');
  useEffect(() => dataStore.subscribe(event => {
    if (event.type === 'storage-warning' || (event.type === 'data-changed' &&
        event.collections.some(collection => ['users', 'roles', 'settings'].includes(collection)))) {
      setResult(undefined);
      setVerified(undefined);
      setGeneration(value => value + 1);
    }
  }), []);
  useEffect(() => {
    const controller = new AbortController();
    setError('');
    const timer = window.setTimeout(() => {
      void apiFetch<{ rows: WorkLogRecipient[] }>('/api/v1/work-log/recipients?' + new URLSearchParams({ q: query.trim() }),
        { signal: controller.signal, cache: 'no-store' })
        .then(value => { if (!controller.signal.aborted && currentScope() === scope) setResult({ rows: value.rows, query, scope, generation }); })
        .catch(err => { if (!controller.signal.aborted) setError(err.message); });
    }, 200);
    return () => { clearTimeout(timer); controller.abort(); };
  }, [query, scope, generation, currentScope]);
  useEffect(() => {
    const id = readRecent(scope);
    setVerified(undefined);
    if (!id || !scope || !online) return;
    const controller = new AbortController();
    const hideAndForget = () => {
      if (controller.signal.aborted || currentScope() !== scope || readRecent(scope) !== id) return;
      setVerified(undefined);
      try { if (readRecent(scope) === id) sessionStorage.removeItem(scope); } catch { /* Storage unavailable. */ }
    };
    // A local ID alone confers neither read authority nor the employee's current name.
    void apiFetch<{ recipient: WorkLogRecipient }>('/api/v1/work-log/recipients/' + encodeURIComponent(id), {
      signal: controller.signal, cache: 'no-store',
    }).then(({ recipient }) => {
      if (!controller.signal.aborted && currentScope() === scope && readRecent(scope) === id && recipient?.id === id) {
        setVerified({ recipient, scope, generation });
      }
    }).catch(error => {
      if (currentScope() === scope && error instanceof ApiError && [403, 404].includes(error.status)) hideAndForget();
    });
    return () => controller.abort();
  }, [scope, generation, online, currentScope]);
  const loaded = result?.query === query && result.scope === scope && result.generation === generation;
  const rows = loaded ? result.rows : [];
  const recent = online && verified && verified.scope === scope && verified.generation === generation && verified.recipient.id === readRecent(scope) && verified.recipient;
  const choices = selected && !rows.some(item => item.id === selected.id) ? [selected, ...rows] : rows;
  return <div className="grid min-w-0 gap-2">
    <label htmlFor="work-log-recipient-select" className="font-semibold">الموظف</label>
    <SearchableSelect id="work-log-recipient-select" label="الموظف" value={selected?.id ?? ''} disabled={disabled}
      search={{ value: query, onChange: setQuery, maxLength: 120 }}
      options={[{ value: '', label: 'اختر موظفًا', fixed: true, disabled: true }, ...choices.map(item => ({
        value: item.id, label: [item.name, item.departmentName, item.stationName].filter(Boolean).join(' · '),
      }))]}
      onChange={id => { const item = rows.find(row => row.id === id); if (item && currentScope() === scope) void onSelect(item); }}
      className="w-full rounded-lg border border-slate-300 bg-white px-3" />
    {recent && !selected && <button type="button" disabled={disabled}
      className="min-h-11 justify-self-start rounded-lg border border-slate-300 bg-white px-3 text-start text-sm font-medium text-slate-800 disabled:opacity-50"
      onClick={event => {
        if (currentScope() !== scope) return;
        const clicked = event.currentTarget;
        void Promise.resolve(onSelect(recent)).then(() => requestAnimationFrame(() => {
          if (currentScope() === scope && (document.activeElement === clicked || document.activeElement === document.body)) {
            document.getElementById('work-log-recipient-select')?.focus();
          }
        }));
      }}>آخر موظف أُضيف له إنجاز: <bdi>{recent.name}</bdi></button>}
    {error && <p role="alert" className="text-rose-700">{error}</p>}
    {!error && !loaded && <p role="status" className="text-slate-600">جارٍ تحميل الموظفين…</p>}
    {!error && loaded && !rows.length && <p role="status" className="text-slate-600">لا توجد نتائج ضمن نطاقك.</p>}
  </div>;
}
