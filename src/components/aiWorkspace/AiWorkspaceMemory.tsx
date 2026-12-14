import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { apiFetch } from '../../services/http';
import {
  aiWorkspaceMemoryStateSchema, copilotInstructionLimit, copilotTemplateModes, type AiWorkspaceMemoryItem, type AiWorkspaceMemoryState,
} from '../../shared/aiWorkspaceMemory';

const endpoint = '/api/v1/ai-workspace/memory';
const field = 'min-h-11 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-slate-900 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600';
const button = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600 disabled:opacity-60';
const errorText = (error: unknown) => error instanceof Error ? error.message : 'تعذّر تحديث الذاكرة.';

export interface AiWorkspaceMemoryProps {
  userId: string;
  dbScope: string;
  enabled?: boolean;
  initialSuggestion?: { title: string; text: string };
  onSuggestionResolved?: () => void;
}

/** Personal memory stored inside Madar. It never sends or applies notes to an AI provider. */
export function AiWorkspaceMemory({ userId, dbScope, enabled = true, initialSuggestion, onSuggestionResolved }: AiWorkspaceMemoryProps) {
  const [state, setState] = useState<AiWorkspaceMemoryState>({ version: 0, items: [] });
  const [template, setTemplate] = useState(false);
  const [title, setTitle] = useState(() => initialSuggestion?.title ?? '');
  const [text, setText] = useState(() => initialSuggestion?.text ?? '');
  const [suggestionDraft, setSuggestionDraft] = useState(() => initialSuggestion !== undefined);
  const [editing, setEditing] = useState<AiWorkspaceMemoryItem | null>(null);
  const [pendingDelete, setPendingDelete] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sequence = useRef(0);
  const pendingCreate = useRef<{ title: string; text: string; requestId: string } | null>(null);

  const refresh = useCallback(async () => {
    const current = ++sequence.current;
    if (!enabled || !userId || !dbScope) { setState({ version: 0, items: [] }); return; }
    setLoading(true);
    setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(endpoint);
      if (current === sequence.current) setState(aiWorkspaceMemoryStateSchema.parse(response.data));
    } catch (cause) { if (current === sequence.current) setError(errorText(cause)); }
    finally { if (current === sequence.current) setLoading(false); }
  }, [enabled, userId, dbScope]);

  useEffect(() => { setState({ version: 0, items: [] }); void refresh(); return () => { sequence.current++; }; }, [refresh]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const url = editing ? `${endpoint}/${encodeURIComponent(editing.id)}` : endpoint;
      if (!editing && (pendingCreate.current?.title !== title || pendingCreate.current?.text !== text)) {
        pendingCreate.current = { title, text, requestId: crypto.randomUUID() };
      }
      const payload = editing ? { version: state.version, title, text }
        : { version: state.version, requestId: pendingCreate.current!.requestId, title, text, ...(template && { template: true }) };
      const response = await apiFetch<{ data: unknown }>(url, { method: editing ? 'PATCH' : 'POST', json: payload });
      setState(aiWorkspaceMemoryStateSchema.parse(response.data));
      pendingCreate.current = null;
      setTemplate(false);
      if (suggestionDraft) onSuggestionResolved?.();
      setSuggestionDraft(false);
      setTitle(''); setText(''); setEditing(null);
    } catch (cause) {
      setError(errorText(cause));
      if (editing && cause instanceof Error && 'status' in cause && cause.status === 409) await refresh();
    } finally { setSaving(false); }
  }

  async function setEnabled(item: AiWorkspaceMemoryItem, enabledValue: boolean) {
    setSaving(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${endpoint}/${encodeURIComponent(item.id)}`, {
        method: 'PATCH', json: { version: state.version, enabled: enabledValue },
      });
      setState(aiWorkspaceMemoryStateSchema.parse(response.data));
    } catch (cause) { setError(errorText(cause)); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setSaving(false); }
  }

  async function remove(item: AiWorkspaceMemoryItem) {
    setSaving(true); setError(null);
    try {
      const response = await apiFetch<{ data: unknown }>(`${endpoint}/${encodeURIComponent(item.id)}`, {
        method: 'DELETE', json: { version: state.version },
      });
      setState(aiWorkspaceMemoryStateSchema.parse(response.data));
      setPendingDelete(null);
      if (editing?.id === item.id) { setEditing(null); setTitle(''); setText(''); }
    } catch (cause) { setError(errorText(cause)); if (cause instanceof Error && 'status' in cause && cause.status === 409) await refresh(); }
    finally { setSaving(false); }
  }

  function beginEdit(item: AiWorkspaceMemoryItem) {
    setSuggestionDraft(false);
    setEditing(item); setTitle(item.title); setText(item.text); setPendingDelete(null);
  }

  const activePreferences = state.items.filter(item => !item.template && item.enabled).length;
  const activeTemplates = state.items.filter(item => item.template && item.enabled).length;
  const textLimit = editing?.copilotMode ? copilotInstructionLimit : 1500;

  return <section aria-labelledby="ai-workspace-memory-title" className="space-y-4 rounded-xl border border-slate-200 bg-white p-4 text-slate-900 shadow-sm">
    <header>
      <h2 id="ai-workspace-memory-title" className="text-lg font-bold">ذاكرتي الشخصية</h2>
      <p className="mt-1 text-sm leading-6 text-slate-700">التفضيلات متاحة عند اختيار الذاكرة. لا تُرسل إلى مزوّد خارجي إلا بعد مراجعة الرسالة وتأكيدها. القوالب تضيفها بنفسك إلى النص.</p>
      {enabled && !loading && !error && !!state.items.length && <p className="mt-2 text-sm font-semibold">
        التفضيلات المفعّلة {activePreferences.toLocaleString('ar')} · قوالب الطلب المفعّلة {activeTemplates.toLocaleString('ar')}
      </p>}
    </header>
    {suggestionDraft && !editing && <div role="status" className="rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm leading-6 text-blue-950">
      <strong className="block">اقتراح بانتظار مراجعتك</strong>
      اقتراح تفضيل من رسالتك. راجعه وعدّله قبل الحفظ. اختر حفظ الملاحظة أو إلغاء الاقتراح قبل تعديل ملاحظة أخرى.
      <button type="button" className={button + ' ms-2'} onClick={() => {
        setSuggestionDraft(false); setTitle(''); setText(''); pendingCreate.current = null;
        onSuggestionResolved?.();
      }} disabled={saving}>إلغاء الاقتراح</button>
    </div>}
    <form onSubmit={event => void save(event)} className="space-y-3 rounded-lg bg-slate-50 p-3">
      {!editing && !suggestionDraft && <label className="flex items-center gap-2 text-sm font-semibold">
        نوع الحفظ
        <select className={field} disabled={!enabled || saving} value={template ? 'template' : 'memory'}
          onChange={event => { setTemplate(event.target.value === 'template'); pendingCreate.current = null; }}>
          <option value="memory">تفضيل شخصي</option>
          <option value="template">قالب طلب</option>
        </select>
      </label>}
      <label className="block text-sm font-semibold">{(editing?.template ?? (!editing && template)) ? 'اسم القالب' : 'عنوان الملاحظة'}
        <input className={field} value={title} maxLength={100} required onChange={event => setTitle(event.target.value)} disabled={!enabled || saving} />
      </label>
      <label className="block text-sm font-semibold">النص
        <textarea className={field + ' min-h-24'} value={text} maxLength={textLimit} required onChange={event => setText(event.target.value)} disabled={!enabled || saving} />
        <span className="mt-1 block text-xs font-normal text-slate-600">{text.length} / {textLimit} حرفًا</span>
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" className={button} disabled={!enabled || saving || !title.trim() || !text.trim()}>
          {saving ? 'جارٍ الحفظ…' : editing ? 'حفظ التعديل' : template ? 'حفظ قالب الطلب' : 'حفظ ملاحظة محلية'}
        </button>
        {editing && <button type="button" className={button} onClick={() => { setEditing(null); setTitle(''); setText(''); }} disabled={saving}>إلغاء التعديل</button>}
        <button type="button" className={button} onClick={() => void refresh()} disabled={!enabled || loading || saving}>تحديث</button>
      </div>
    </form>
    {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
    {loading ? <p role="status" className="text-sm text-slate-700">جارٍ تحميل الملاحظات…</p> : state.items.length === 0
      ? <p className="rounded-lg border border-dashed border-slate-300 p-4 text-sm text-slate-700">لا توجد ملاحظات محفوظة.</p>
      : <ul className="space-y-3">{state.items.map(item => <li key={item.id} className="rounded-lg border border-slate-200 p-3">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="min-w-0 flex-1">
            <h3 className="break-words font-bold">{item.title}</h3>
            {item.copilotMode && <p className="text-xs font-semibold text-blue-800">{copilotTemplateModes[item.copilotMode]}</p>}
            <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-6 text-slate-700">{item.text}</p>
            <p className="mt-2 text-xs text-slate-600">{item.template ? 'قالب طلب' : 'تفضيل'} · {item.enabled ? 'مفعّل' : 'متوقف'}</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="button" className={button} onClick={() => beginEdit(item)} disabled={saving || suggestionDraft}>تعديل</button>
            <button type="button" className={button} onClick={() => void setEnabled(item, !item.enabled)} disabled={saving}>
              {item.enabled ? 'إيقاف' : 'تفعيل'}
            </button>
            {pendingDelete === item.id
              ? <><button type="button" className={button + ' border-red-300 text-red-800'} onClick={() => void remove(item)} disabled={saving}>تأكيد الحذف</button>
                <button type="button" className={button} onClick={() => setPendingDelete(null)} disabled={saving}>إلغاء</button></>
              : <button type="button" className={button} onClick={() => setPendingDelete(item.id)} disabled={saving}>حذف</button>}
          </div>
        </div>
      </li>)}</ul>}
  </section>;
}
