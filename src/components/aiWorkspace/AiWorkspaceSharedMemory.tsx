import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../services/http';
import {
  aiWorkspaceSharedMemoryResponseSchema, type AiWorkspaceSharedMemoryResponse,
  type AiWorkspaceSharedMemoryScope,
} from '../../shared/aiWorkspaceSharedMemory';

const endpoint = '/api/v1/ai-workspace/shared-memory';
const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60';
const errorText = (error: unknown) => error instanceof Error ? error.message : 'تعذّر تحديث الذاكرة المشتركة.';

export interface AiWorkspaceSharedMemoryProps { userId: string; dbScope: string; enabled?: boolean }

/** Read and administer current institution/station/department facts stored only in Madar. */
export function AiWorkspaceSharedMemory({ userId, dbScope, enabled = true }: AiWorkspaceSharedMemoryProps) {
  const [data, setData] = useState<AiWorkspaceSharedMemoryResponse>({ scopes: [] });
  const [selectedScope, setSelectedScope] = useState<AiWorkspaceSharedMemoryScope | ''>('');
  const [key, setKey] = useState('');
  const [text, setText] = useState('');
  const [editing, setEditing] = useState<{ scope: AiWorkspaceSharedMemoryScope; id: string } | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const writableScopes = useMemo(() => data.scopes.filter(scope => scope.canEdit), [data.scopes]);

  const refresh = useCallback(async () => {
    const seq = ++sequence.current;
    if (!enabled || !userId || !dbScope) { setData({ scopes: [] }); return; }
    setLoading(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(endpoint, { cache: 'no-store' });
      if (seq === sequence.current) {
        const next = aiWorkspaceSharedMemoryResponseSchema.parse(response.data);
        setData(next);
        setSelectedScope(current => current && next.scopes.some(scope => scope.kind === current && scope.canEdit)
          ? current : next.scopes.find(scope => scope.canEdit)?.kind || '');
      }
    } catch (cause) { if (seq === sequence.current) setError(errorText(cause)); }
    finally { if (seq === sequence.current) setLoading(false); }
  }, [enabled, userId, dbScope]);

  useEffect(() => { setData({ scopes: [] }); setKey(''); setText(''); setEditing(null); void refresh();
    return () => { sequence.current++; }; }, [refresh]);

  const selected = data.scopes.find(scope => scope.kind === selectedScope);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !selected?.canEdit || !selectedScope) return;
    setBusy(true); setError(null);
    try {
      const path = editing ? `${endpoint}/${editing.scope}/${encodeURIComponent(editing.id)}` : `${endpoint}/${selectedScope}`;
      const response = await apiFetch<{ data: unknown }>(path, { method: editing ? 'PATCH' : 'POST', json: editing
        ? { version: selected.version, key, text }
        : { version: selected.version, key, text } });
      const updated = aiWorkspaceSharedMemoryResponseSchema.parse({ scopes: data.scopes.map(scope =>
        scope.kind === selectedScope ? response.data : scope) });
      setData(updated); setKey(''); setText(''); setEditing(null);
    } catch (cause) { setError(errorText(cause)); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setBusy(false); }
  }

  async function toggle(scope: AiWorkspaceSharedMemoryScope, id: string, currentEnabled: boolean) {
    const target = data.scopes.find(item => item.kind === scope);
    if (!target?.canEdit || busy) return;
    setBusy(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${endpoint}/${scope}/${encodeURIComponent(id)}`, {
        method: 'PATCH', json: { version: target.version, enabled: !currentEnabled },
      });
      setData(aiWorkspaceSharedMemoryResponseSchema.parse({ scopes: data.scopes.map(item => item.kind === scope ? response.data : item) }));
    } catch (cause) { setError(errorText(cause)); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setBusy(false); }
  }

  async function remove(scope: AiWorkspaceSharedMemoryScope, id: string) {
    const target = data.scopes.find(item => item.kind === scope);
    if (!target?.canEdit || busy) return;
    setBusy(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${endpoint}/${scope}/${encodeURIComponent(id)}`, {
        method: 'DELETE', json: { version: target.version },
      });
      setData(aiWorkspaceSharedMemoryResponseSchema.parse({ scopes: data.scopes.map(item => item.kind === scope ? response.data : item) }));
      if (editing?.id === id) { setEditing(null); setKey(''); setText(''); }
    } catch (cause) { setError(errorText(cause)); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setBusy(false); }
  }

  function beginEdit(scope: AiWorkspaceSharedMemoryScope, item: { id: string; key: string; text: string }) {
    setSelectedScope(scope); setEditing({ scope, id: item.id }); setKey(item.key); setText(item.text);
  }

  return <section aria-labelledby="ai-workspace-shared-memory-title" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
    <header>
      <h2 id="ai-workspace-shared-memory-title" className="text-lg font-bold">ذاكرة المؤسسة والمحطة والقسم</h2>
      <p className="mt-1 text-sm leading-6 text-slate-700">حقائق وتفضيلات عمل مشتركة تحفظ داخل مدار. لا تضف أسرارًا أو بيانات شخصية أو تعليمات تحريرية. لا تُرسل هذه المعلومات تلقائيًا؛ لا يستخدمها المساعد المحلي إلا بعد اختيارك ذلك صراحةً.</p>
    </header>
    {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {loading ? <p role="status" className="text-sm text-slate-700">جارٍ تحميل ذاكرة النطاقات…</p> : data.scopes.length === 0
      ? <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-700">لا تتوفر نطاقات ذاكرة لهذا الحساب.</p>
      : <div className="space-y-4">{data.scopes.map(scope => <section key={scope.kind} aria-label={'ذاكرة ' + scope.label} className="space-y-3 rounded-lg border border-slate-200 p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div><h3 className="font-bold">{scope.kind === 'institution' ? 'المؤسسة' : scope.kind === 'station' ? 'محطتي' : 'قسمي'} · {scope.label}</h3>
            <p className="text-xs text-slate-600">{scope.canEdit ? 'يمكنك إدارة هذا النطاق' : 'قراءة فقط'} · الإصدار {scope.version}</p></div>
          {!scope.canEdit && <span className="rounded-full bg-slate-100 px-2 py-1 text-xs text-slate-700">قراءة فقط</span>}
        </div>
        {scope.items.length === 0 ? <p className="text-sm text-slate-600">لا توجد حقائق أو تفضيلات مسجلة.</p> : <ul className="space-y-2">{scope.items.map(item => <li key={item.id} className="rounded-lg bg-slate-50 p-3">
          <div className="flex flex-wrap items-start justify-between gap-3"><div className="min-w-0 flex-1">
            <h4 className="font-semibold">{item.key}</h4><p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{item.text}</p>
            <p className="mt-1 text-xs text-slate-600">{item.enabled ? 'مفعّلة للاستخدام المحلي عند اختيار الذاكرة صراحةً' : 'متوقفة'}</p>
          </div>{scope.canEdit && <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => beginEdit(scope.kind, item)} disabled={busy}>تعديل</button>
            <button type="button" className={button} onClick={() => void toggle(scope.kind, item.id, item.enabled)} disabled={busy}>{item.enabled ? 'إيقاف' : 'تفعيل'}</button>
            <button type="button" className={button} onClick={() => void remove(scope.kind, item.id)} disabled={busy}>حذف</button>
          </div>}</div>
        </li>)}</ul>}
      </section>)}</div>}
    {writableScopes.length > 0 && <form onSubmit={event => void save(event)} className="space-y-3 rounded-lg bg-slate-50 p-3">
      <h3 className="font-bold">{editing ? 'تعديل معلومة أو تفضيل' : 'إضافة معلومة أو تفضيل'}</h3>
      <label className="block text-sm font-semibold">النطاق
        <select className={field + ' mt-1'} value={selectedScope} disabled={busy || !!editing} onChange={event => setSelectedScope(event.target.value as AiWorkspaceSharedMemoryScope)}>
          {writableScopes.map(scope => <option key={scope.kind} value={scope.kind}>{scope.label}</option>)}
        </select>
      </label>
      <label className="block text-sm font-semibold">عنوان موجز
        <input className={field + ' mt-1'} value={key} maxLength={80} required disabled={busy} onChange={event => setKey(event.target.value)} />
      </label>
      <label className="block text-sm font-semibold">المعلومة أو التفضيل
        <textarea className={field + ' mt-1 min-h-24'} value={text} maxLength={1000} required disabled={busy} onChange={event => setText(event.target.value)} />
        <span className="mt-1 block text-xs font-normal text-slate-600">{text.length} / 1000 حرفًا</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button} disabled={busy || !key.trim() || !text.trim()}>{busy ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديل' : 'حفظ في النطاق'}</button>
        {editing && <button type="button" className={button} disabled={busy} onClick={() => { setEditing(null); setKey(''); setText(''); }}>إلغاء التعديل</button>}
        <button type="button" className={button} onClick={() => void refresh()} disabled={loading || busy}>تحديث</button>
      </div>
    </form>}
  </section>;
}
