import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch } from '../../services/http';
import {
  aiWorkspaceProjectReferenceCandidateSchema, aiWorkspaceProjectReferencesViewSchema,
  type AiWorkspaceProjectReferenceCandidate, type AiWorkspaceProjectReferencesView,
} from '../../shared/aiWorkspaceProjectReferences';

const field = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60';
const base = (projectId: string) => `/api/v1/ai-workspace/projects/${encodeURIComponent(projectId)}`;

export interface AiWorkspaceProjectReferencesProps {
  projectId: string;
  dbScope?: string;
  enabled?: boolean;
  onNavigate?: (path: string) => void;
}

/** Local project links to records the current actor may read; no copied source text or external URLs. */
export function AiWorkspaceProjectReferences({ projectId, dbScope = '', enabled = true, onNavigate }: AiWorkspaceProjectReferencesProps) {
  const [state, setState] = useState<AiWorkspaceProjectReferencesView>({ version: 0, items: [] });
  const [query, setQuery] = useState('');
  const [collection, setCollection] = useState('');
  const [candidates, setCandidates] = useState<AiWorkspaceProjectReferenceCandidate[]>([]);
  const [notes, setNotes] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    if (!enabled || !projectId) { setState({ version: 0, items: [] }); setCandidates([]); return; }
    setLoading(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(base(projectId) + '/references', { cache: 'no-store' });
      if (current === sequence.current) setState(aiWorkspaceProjectReferencesViewSchema.parse(response.data));
    } catch (cause) { if (current === sequence.current) setError(cause instanceof Error ? cause.message : 'تعذّر تحميل مراجع المشروع.'); }
    finally { if (current === sequence.current) setLoading(false); }
  }, [enabled, projectId, dbScope]);

  useEffect(() => { setState({ version: 0, items: [] }); setCandidates([]); setQuery(''); setNotes({}); void refresh();
    return () => { sequence.current++; }; }, [refresh]);

  async function search(event: React.FormEvent) {
    event.preventDefault();
    if (busy || query.trim().length < 2) return;
    setBusy(true); setError(null);
    try {
      const params = new URLSearchParams({ q: query.trim(), limit: '20' });
      if (collection) params.set('collection', collection);
      const response = await apiFetch<{ data: unknown[] }>(base(projectId) + '/reference-candidates?' + params, { cache: 'no-store' });
      setCandidates(response.data.map(row => aiWorkspaceProjectReferenceCandidateSchema.parse(row)));
      if (!response.data.length) setError('لا توجد سجلات مطابقة ضمن صلاحياتك الحالية.');
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذّر البحث في السجلات.'); }
    finally { setBusy(false); }
  }

  async function add(candidate: AiWorkspaceProjectReferenceCandidate) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(base(projectId) + '/references', { method: 'POST', json: {
        version: state.version, collection: candidate.collection, targetId: candidate.targetId, note: '',
      } });
      setState(aiWorkspaceProjectReferencesViewSchema.parse(response.data));
      setCandidates(items => items.filter(item => !(item.collection === candidate.collection && item.targetId === candidate.targetId)));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذّرت إضافة المرجع.'); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setBusy(false); }
  }

  async function updateNote(id: string) {
    if (busy) return;
    const current = state.items.find(item => item.id === id);
    if (!current) return;
    setBusy(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${base(projectId)}/references/${encodeURIComponent(id)}`, {
        method: 'PATCH', json: { version: state.version, note: notes[id] ?? current.note },
      });
      setState(aiWorkspaceProjectReferencesViewSchema.parse(response.data));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذّر حفظ الملاحظة.'); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setBusy(false); }
  }

  async function remove(id: string) {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${base(projectId)}/references/${encodeURIComponent(id)}`, {
        method: 'DELETE', json: { version: state.version },
      });
      setState(aiWorkspaceProjectReferencesViewSchema.parse(response.data));
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'تعذّر حذف المرجع.'); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setBusy(false); }
  }

  return <section aria-labelledby="ai-workspace-project-references-title" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
    <header>
      <h2 id="ai-workspace-project-references-title" className="text-lg font-bold">مراجع المشروع</h2>
      <p className="mt-1 text-sm leading-6 text-slate-700">روابط إلى سجلات مدار التي تستطيع قراءتها. يعاد التحقق من الصلاحية عند كل عرض؛ لا تُنسخ نصوص السجلات.</p>
    </header>
    <form onSubmit={event => void search(event)} className="flex flex-wrap items-end gap-2 rounded-lg bg-slate-50 p-3">
      <label className="min-w-48 flex-1 text-sm font-semibold">ابحث في سجلات مدار
        <input className={field + ' mt-1 w-full'} value={query} onChange={event => setQuery(event.target.value)} minLength={2} maxLength={100} disabled={!enabled || busy} />
      </label>
      <label className="text-sm font-semibold">نوع السجل
        <select className={field + ' mt-1'} value={collection} onChange={event => setCollection(event.target.value)} disabled={!enabled || busy}>
          <option value="">كل الأنواع</option><option value="news">الأخبار</option><option value="stories">التغطيات</option>
          <option value="tasks">المهام</option><option value="productionCards">التكليفات</option><option value="media">الوسائط</option>
        </select>
      </label>
      <button type="submit" className={button} disabled={!enabled || busy || query.trim().length < 2}>{busy ? 'جارٍ البحث…' : 'بحث'}</button>
    </form>
    {error && <p role="alert" className="rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900">{error}</p>}
    {candidates.length > 0 && <ul aria-label="نتائج سجلات مدار" className="space-y-2">{candidates.map(candidate => <li key={candidate.collection + ':' + candidate.targetId} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200 p-3">
      <div><span className="block font-semibold">{candidate.title}</span><span className="text-xs text-slate-600">{candidate.collection}</span></div>
      <button type="button" className={button} onClick={() => void add(candidate)} disabled={busy}>إضافة إلى المشروع</button>
    </li>)}</ul>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="font-bold">المراجع المرتبطة ({state.items.length})</h3>
      <button type="button" className={button} onClick={() => void refresh()} disabled={!enabled || loading || busy}>تحديث المراجع</button>
    </div>
    {loading ? <p role="status" className="text-sm text-slate-700">جارٍ تحميل المراجع…</p> : state.items.length === 0
      ? <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-700">لا توجد مراجع مرتبطة بالمشروع.</p>
      : <ul className="space-y-3">{state.items.map(item => <li key={item.id} className="rounded-lg border border-slate-200 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            {item.available && item.path
              ? <a href={item.path} onClick={event => { if (onNavigate) { event.preventDefault(); onNavigate(item.path!); } }} className="font-bold text-blue-800 underline underline-offset-2">{item.title}</a>
              : <span className="font-semibold text-slate-600">سجل غير متاح ضمن صلاحياتك الحالية</span>}
            <p className="mt-1 text-xs text-slate-600">{item.collection}</p>
            {item.available && <label className="mt-2 block text-sm">ملاحظة داخلية لهذا المشروع
              <input className={field + ' mt-1 w-full'} value={notes[item.id] ?? item.note} maxLength={1000}
                onChange={event => setNotes(value => ({ ...value, [item.id]: event.target.value }))} disabled={busy} />
            </label>}
          </div>
          <div className="flex gap-2">
            {item.available && <button type="button" className={button} onClick={() => void updateNote(item.id)} disabled={busy}>{busy ? 'جارٍ الحفظ…' : 'حفظ الملاحظة'}</button>}
            <button type="button" className={button} onClick={() => void remove(item.id)} disabled={busy}>إزالة المرجع</button>
          </div>
        </div>
      </li>)}</ul>}
  </section>;
}
