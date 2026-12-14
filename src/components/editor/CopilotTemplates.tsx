import { useContext, useEffect, useState } from 'react';
import { AssistantEntryContext } from '../aiWorkspace/AssistantEntry';
import { apiFetch, ApiError } from '../../services/http';
import {
  aiWorkspaceMemoryStateSchema, copilotInstructionLimit, copilotTemplateModes,
  type AiWorkspaceMemoryState, type CopilotTemplateMode,
} from '../../shared/aiWorkspaceMemory';

type Props = {
  mode: CopilotTemplateMode;
  instruction: string;
  busy: boolean;
  onUse: (text: string) => void;
};
const endpoint = '/api/v1/ai-workspace/memory';
const control = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 font-semibold text-slate-800 disabled:opacity-50';
const primary = 'min-h-11 rounded-lg bg-blue-700 px-3 font-bold text-white disabled:opacity-50';

export function CopilotTemplates(props: Props) {
  if (!useContext(AssistantEntryContext)) return null;
  return <TemplatePanel {...props} />;
}

function TemplatePanel(props: Props) {
  const [open, setOpen] = useState(false);
  return <details className="rounded-xl border border-slate-200 bg-slate-50 px-3 text-sm"
    onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="min-h-11 cursor-pointer py-3 font-bold text-blue-800">
      إدارة قوالبي · {copilotTemplateModes[props.mode]}
    </summary>
    {open && <TemplateLibrary key={props.mode} {...props} />}
  </details>;
}

function TemplateLibrary({ mode, instruction, busy, onUse }: Props) {
  const [state, setState] = useState<AiWorkspaceMemoryState>();
  const [reload, setReload] = useState(0);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [selected, setSelected] = useState('');
  const [draft, setDraft] = useState<{ id?: string; title: string; text: string; requestId: string }>();
  const [deleting, setDeleting] = useState(false);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetch<{ data: unknown }>(endpoint, { signal: controller.signal }).then(response => {
      if (!controller.signal.aborted) setState(aiWorkspaceMemoryStateSchema.parse(response.data));
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof ApiError ? cause.message : 'تعذّر تحميل القوالب.');
    });
    return () => controller.abort();
  }, [reload]);

  const items = state?.items.filter(item => item.template && item.copilotMode === mode) ?? [];
  const current = items.find(item => item.id === selected);
  const disabled = busy || saving;
  async function save() {
    if (!state || disabled || (!draft && !(deleting && current))) return;
    const id = deleting ? current?.id : draft?.id;
    setSaving(true);
    setError('');
    setNotice('');
    try {
      const response = await apiFetch<{ data: unknown }>(id ? endpoint + '/' + id : endpoint, {
        method: deleting ? 'DELETE' : id ? 'PATCH' : 'POST',
        json: {
          version: state.version,
          ...(draft && { title: draft.title, text: draft.text }),
          ...(!id && { template: true, copilotMode: mode, requestId: draft?.requestId }),
        },
      });
      const next = aiWorkspaceMemoryStateSchema.parse(response.data);
      setState(next);
      setSelected(deleting ? '' : id ?? next.items.find(item => !state.items.some(old => old.id === item.id))?.id ?? '');
      setNotice(deleting ? 'حُذف القالب.' : 'حُفظ القالب. اختر «استخدام القالب» لنقل التعليمات إلى حقل التوجيه.');
      setDraft(undefined);
      setDeleting(false);
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : 'تعذّر حفظ التغييرات.');
    } finally { setSaving(false); }
  }

  return <div className="grid min-w-0 gap-2 pb-3">
    <p className="text-xs leading-5 text-slate-700">تُحفظ قوالب هذا الوضع في ذاكرتك الشخصية في مدار. راجع التوجيه قبل توليد المقترحات.</p>
    {error && <div className="space-y-1">
      <p role="alert" className="text-rose-800">{error}</p>
      <button type="button" className={control} disabled={disabled} onClick={() => {
        setDraft(undefined); setDeleting(false); setState(undefined); setError(''); setReload(count => count + 1);
      }}>{draft ? 'تجاهل التعديل وإعادة التحميل' : 'إعادة تحميل القوالب'}</button>
    </div>}
    {notice && <p role="status" className="text-blue-800">{notice}</p>}
    {!state && !error && <p role="status">جارٍ تحميل القوالب…</p>}
    {state && !draft && !deleting && <>
      <div className="flex flex-wrap gap-2">
        {items.length ? <select aria-label="قوالب الوضع الحالي" className={control + ' min-w-0 max-w-full flex-1'}
          disabled={disabled} value={selected} onChange={event => { setSelected(event.target.value); setNotice(''); }}>
          <option value="">اختر قالبًا</option>
          {items.map(item => <option key={item.id} value={item.id}>{item.title}{!item.enabled && ' (معطّل)'}</option>)}
        </select> : <span className="self-center">لا توجد قوالب لهذا الوضع.</span>}
        <button type="button" className={control} disabled={disabled} onClick={() => {
          setNotice(''); setDraft({ title: '', text: instruction, requestId: crypto.randomUUID() });
        }}>قالب جديد</button>
      </div>
      {current && <>
        <p dir="auto" className="whitespace-pre-wrap wrap-anywhere rounded-lg bg-white p-2">{current.text}</p>
        {!current.enabled && <p>هذا القالب معطّل. يمكنك تفعيله من «ذاكرتي الشخصية».</p>}
        <div className="flex flex-wrap gap-2">
          <button type="button" className={primary} disabled={disabled || !current.enabled} onClick={() => {
            onUse(current.text); setNotice('نُسخت التعليمات إلى حقل التوجيه. يمكنك تعديلها لهذه المرة.');
          }}>استخدام القالب</button>
          <button type="button" className={control} disabled={disabled} onClick={() => {
            setNotice(''); setDraft({ id: current.id, title: current.title, text: current.text, requestId: '' });
          }}>تعديل القالب</button>
          <button type="button" className={control} disabled={disabled} onClick={() => { setNotice(''); setDeleting(true); }}>حذف القالب</button>
        </div>
      </>}
    </>}
    {draft && <>
      <label className="grid gap-1 font-semibold">اسم القالب
        <input className={control + ' w-full'} maxLength={100} value={draft.title} disabled={disabled}
          onChange={event => setDraft({ ...draft, title: event.target.value })} />
      </label>
      <label className="grid gap-1 font-semibold">تعليمات القالب
        <textarea className={control + ' w-full py-2'} rows={3} maxLength={copilotInstructionLimit} value={draft.text}
          placeholder="مثلاً اختصر المقدمة إلى جملتين مع الحفاظ على الأسماء والأرقام."
          disabled={disabled} onChange={event => setDraft({ ...draft, text: event.target.value })} />
      </label>
      <span className="text-xs text-slate-600">{draft.text.length} / {copilotInstructionLimit} حرفًا</span>
    </>}
    {deleting && <p>هل تريد حذف «{current?.title}» من قوالبك الشخصية؟</p>}
    {(draft || deleting) && <div className="flex flex-wrap gap-2">
      <button type="button" className={primary} disabled={disabled || !!draft && (!draft.title.trim() || !draft.text.trim())}
        onClick={() => void save()}>{deleting ? 'تأكيد حذف القالب' : 'حفظ القالب'}</button>
      <button type="button" className={control} disabled={disabled}
        onClick={() => { setDraft(undefined); setDeleting(false); setError(''); }}>إلغاء</button>
    </div>}
  </div>;
}
