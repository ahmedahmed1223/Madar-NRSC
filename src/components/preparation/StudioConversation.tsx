import { useContext, useEffect, useRef, useState } from 'react';
import { AssistantEntryContext } from '../aiWorkspace/AssistantEntry';
import { ArrowUpLeft, BookmarkPlus, FileText, MessageSquareText, Search, Send, Square, X } from 'lucide-react';
import { ApiError, apiFetch } from '../../services/http';
import type { AiServiceFeatureStatus } from '../../shared/aiServicePreferences';
import { createCopilotCaller } from '../../services/copilot';
import { dataStore } from '../../services/dataStore';
import type { IdeaSeed } from './StudioIdeaBank';
import { StudioGoogleAccount } from './StudioGoogleAccount';
import { StudioStyleGuidance } from './StudioStyleGuidance';
import type { StudioEvidenceHit, StudioEvidenceKind } from '../../shared/studioEvidence';
import { buildCopilotRequest, type AiProviderId, type CopilotWorkspace } from '../../shared/aiReview';

type Intent = 'IDEAS' | 'QUESTIONS' | 'GUESTS';
type Suggestion = { title: string; reason: string };
type Exchange = { id: number; question: string; proposals: Suggestion[] };
type ProviderStatus = {
  providers: { id: AiProviderId; model: string }[];
  defaultProvider: AiProviderId | null;
  featureProviders?: AiServiceFeatureStatus;
  featurePolicyRevision?: string;
  budget?: { remaining: number; blocked?: string };
};
const providerNames: Record<AiProviderId, string> = { openai: 'OpenAI', openrouter: 'OpenRouter', gemini: 'Gemini API', anthropic: 'Anthropic', deepseek: 'DeepSeek', ollama: 'Ollama', custom: 'اتصال مخصّص', 'google-account': 'Gemini عبر Google' };
const prompts: Record<CopilotWorkspace, { intent: Intent; label: string; starter: string }[]> = {
  newsroom: [
    { intent: 'IDEAS', label: 'زوايا التغطية', starter: 'اقترح زوايا لتغطية موضوع' },
    { intent: 'QUESTIONS', label: 'أسئلة للمصادر', starter: 'ما الأسئلة التي تساعدنا على التحقّق من' },
    { intent: 'GUESTS', label: 'أصوات وخبرات', starter: 'ما التخصصات التي يمكن دعوتها لمناقشة' },
  ],
  programmes: [
    { intent: 'IDEAS', label: 'أفكار الحلقات', starter: 'اقترح محاور لحلقة عن' },
    { intent: 'QUESTIONS', label: 'أسئلة المقابلة', starter: 'اقترح أسئلة للضيف عن' },
    { intent: 'GUESTS', label: 'ضيوف محتملون', starter: 'ما التخصصات المناسبة لحلقة عن' },
  ],
};
const control = 'inline-flex min-h-11 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-sm font-semibold text-slate-800 hover:bg-slate-50 disabled:opacity-50';
const maxText = 5000;

export function StudioConversation({ workspace, userId, selectedTitle, selectedEvidence = [], onRemoveEvidence, onOpenEvidence, onKeepIdea }: {
  workspace: CopilotWorkspace;
  userId: string;
  selectedTitle?: string;
  selectedEvidence?: StudioEvidenceHit[];
  onRemoveEvidence?: (kind: StudioEvidenceKind, id: string) => void;
  onOpenEvidence?: () => void;
  onKeepIdea: (seed: IdeaSeed) => void;
}) {
  const [draft, setDraft] = useState('');
  const workspaceAvailable = !!useContext(AssistantEntryContext);
  const [mode, setMode] = useState<Intent>('IDEAS');
  const [status, setStatus] = useState<ProviderStatus>();
  const [chosenProvider, setProvider] = useState<AiProviderId | ''>('');
  const route = status?.featureProviders?.[mode];
  const provider = route === null ? '' : route?.provider ?? chosenProvider;
  const [reload, setReload] = useState(0);
  const [failure, setFailure] = useState('');
  const [busy, setBusy] = useState(false);
  const [exchanges, setExchanges] = useState<Exchange[]>([]);
  const [replyTo, setReplyTo] = useState<Exchange | null>(null);
  const [caller] = useState(createCopilotCaller);
  const [confirmedEvidence, setConfirmedEvidence] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const composer = useRef<HTMLTextAreaElement>(null);
  const transcript = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    setStatus(undefined);
    setProvider('');
    void apiFetch<ProviderStatus>('/api/v1/ai/status?workspace=' + workspace, { signal: controller.signal }).then(result => {
      if (controller.signal.aborted) return;
      setStatus(result);
      setProvider(result.defaultProvider || '');
    }).catch(() => {
      if (!controller.signal.aborted) setFailure('تعذّر تحميل إعدادات المساعد.');
    });
    return () => controller.abort();
  }, [reload, workspace]);

  useEffect(() => () => active.current?.abort(), []);

  useEffect(() => {
    if (exchanges.length && transcript.current) transcript.current.scrollTop = transcript.current.scrollHeight;
  }, [exchanges]);

  const stop = () => {
    active.current?.abort();
    active.current = null;
    setBusy(false);
  };
  const blocked = !!status?.budget?.blocked || status?.budget?.remaining === 0;
  const published = selectedEvidence.filter(item => item.kind === 'news' && item.publishedExcerpt).slice(0, 6);
  const references = published.map(({ id, version }) => ({ kind: 'news' as const, id, version }));
  const evidenceKey = JSON.stringify([userId, workspace, mode, provider, status?.featurePolicyRevision, references]);
  const send = async () => {
    const entry = dataStore.workspaceEntryScope(userId);
    const question = draft.trim();
    if (!entry || !question || !provider || blocked || active.current) return;
    const previous = replyTo?.proposals.map(item => item.title + ' — ' + item.reason).join('\n').slice(0, 2400);
    const content = previous ? question + '\n\nآخر رد اختار المستخدم إرفاقه للمراجعة:\n' + previous : question;
    const payload = buildCopilotRequest({ mode, content, provider, localOnly: false });
    const publishedEvidence = references.length && confirmedEvidence === evidenceKey
      ? { confirmed: true, references } : undefined;
    setConfirmedEvidence(null);
    const controller = new AbortController();
    active.current = controller;
    setBusy(true);
    setFailure('');
    try {
      const result = await caller<{ data: { type: Intent; suggestions: Suggestion[] }; budget?: ProviderStatus['budget'] }>(
        { ...payload, workspace, featurePolicyRevision: status?.featurePolicyRevision, publishedEvidence }, controller.signal,
      );
      if (controller.signal.aborted || dataStore.workspaceEntryScope(userId) !== entry) return;
      if (result.data?.type !== mode || !Array.isArray(result.data.suggestions)) throw new Error('تعذّر قراءة رد المساعد.');
      if (result.budget) setStatus(current => current && { ...current, budget: result.budget });
      setExchanges(current => [...current.slice(-7), { id: Date.now(), question, proposals: result.data.suggestions }]);
      setDraft('');
      setReplyTo(null);
    } catch (error) {
      if (!controller.signal.aborted && dataStore.workspaceEntryScope(userId) === entry) {
        setFailure(error instanceof Error ? error.message : 'تعذّر الحصول على رد. أعد المحاولة.');
        if (error instanceof ApiError && ['AI_FEATURE_ROUTE_CONFLICT', 'AI_SERVICE_SETTINGS_CHANGED',
          'AI_FEATURE_DISABLED', 'AI_PROVIDER_DISABLED'].includes(error.code ?? '')) setReload(value => value + 1);
      }
    } finally {
      if (active.current === controller) {
        active.current = null;
        setBusy(false);
      }
    }
  };

  return (
    <section aria-labelledby="studio-assistant" className="min-w-0 rounded-xl border border-slate-200 bg-white">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 p-4">
        <h2 id="studio-assistant" tabIndex={-1} className="flex items-center gap-2 font-bold text-slate-900"><MessageSquareText size={18} aria-hidden="true" />المحادثة مع المساعد</h2>
        {route && <p className="text-sm font-semibold" role="status">{providerNames[route.provider]} · <bdi>{route.model}</bdi></p>}
        {route === undefined && status && status.providers.length > 0 && <label className="min-w-0">
          <span className="sr-only">مزوّد المساعد</span>
          <select className={control + ' max-w-full'} disabled={busy} value={provider} onChange={event => setProvider(event.target.value as AiProviderId)}>
            <option value="" disabled>اختر المزوّد</option>
            {status.providers.map(item => <option key={item.id} value={item.id}>{providerNames[item.id]} · {item.model}</option>)}
          </select>
        </label>}
      </div>
      <div className="space-y-2 border-b border-slate-200 px-4 py-3 text-sm">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="min-w-0 flex-1 break-words text-slate-600">
            {selectedTitle ? <><span className="font-semibold text-slate-900">السجل قيد العمل</span> · {selectedTitle}</> : 'يمكن البدء بموضوع أو مصدر معتمد.'}
          </p>
          {onOpenEvidence && <button type="button" className={control} onClick={onOpenEvidence}>
            <Search size={16} aria-hidden="true" />المصادر
          </button>}
        </div>
        {!!selectedEvidence.length && <div className="grid gap-2">
          <p className="text-xs text-slate-600">المراجع المختارة للقراءة داخل مدار</p>
          <ul aria-label="المراجع المختارة" className="divide-y divide-slate-200">
            {selectedEvidence.map(item => <li key={item.kind + ':' + item.id} className="flex min-w-0 items-center justify-between gap-2">
              <a href={item.href} target="_blank" rel="noopener noreferrer"
                className="inline-flex min-h-11 min-w-0 items-center gap-2 break-words font-semibold text-blue-700">
                <FileText className="shrink-0" size={15} aria-hidden="true" /><span className="wrap-anywhere">{item.title}</span>
              </a>
              {onRemoveEvidence && <button type="button" aria-label={'إزالة المرجع ' + item.title}
                className="inline-grid size-11 shrink-0 place-items-center rounded-lg hover:bg-slate-100" onClick={() => onRemoveEvidence(item.kind, item.id)}>
                <X size={16} aria-hidden="true" />
              </button>}
            </li>)}
          </ul>
        </div>}
      </div>
      <StudioStyleGuidance workspace={workspace} />
      <StudioGoogleAccount workspace={workspace} onDisconnected={() => setReload(value => value + 1)} />
      <div ref={transcript} role="log" aria-label="محادثة الإعداد" tabIndex={0} className="max-h-[min(42vh,28rem)] space-y-4 overflow-auto p-4 text-sm">
        {exchanges.length ? exchanges.map(item => (
          <article key={item.id} className="space-y-2">
            <p className="ms-4 whitespace-pre-line wrap-anywhere rounded-lg bg-blue-50 p-3 font-semibold text-blue-900">{item.question}</p>
            <div className="me-4 space-y-2 rounded-lg border border-slate-200 p-3">
              <h3 className="font-semibold text-slate-900">مقترحات للمراجعة</h3>
              {item.proposals.length ? <ol className="list-decimal space-y-2 ps-5">
                {item.proposals.map((suggestion, index) => <li key={index} className="wrap-anywhere text-slate-700">
                  <strong className="text-slate-900">{suggestion.title}</strong>
                  <p>{suggestion.reason}</p>
                  <button className="inline-flex min-h-11 items-center gap-1.5 text-start text-xs font-semibold text-blue-700 hover:underline"
                    type="button" aria-label={'حفظ فكرة ' + suggestion.title} onClick={() => onKeepIdea({
                      title: suggestion.title, reason: suggestion.reason, angle: item.question,
                    })}>
                    <BookmarkPlus size={15} aria-hidden="true" />حفظ كفكرة
                  </button>
                </li>)}
              </ol> : <p className="text-slate-700">لم يصل مقترح لهذا الطلب. أضف تفاصيل للموضوع ثم جرّب مجددًا.</p>}
              {!!item.proposals.length && <div className="flex flex-wrap gap-2">
                <button type="button" className={control} disabled={busy} onClick={() => { setReplyTo(item); composer.current?.focus(); }}>
                  <ArrowUpLeft size={15} aria-hidden="true" />تابع هذا الرد
                </button>
                {workspaceAvailable && <button
                  type="button"
                  className={control + ' text-blue-800'}
                  onClick={() => {
                    const summary = item.proposals.map((p, idx) => `${idx + 1}. ${p.title}: ${p.reason}`).join('\n');
                    const text = (`متابعة من استوديو الإعداد حول: ${item.question}\n\nالمقترحات:\n${summary}`).slice(0, 4000);
                    window.dispatchEvent(new CustomEvent('madar:open-unified-assistant', { detail: { workspace, text } }));
                  }}
                >
                  متابعة في مساعد مدار الموحّد
                </button>}
              </div>}
            </div>
          </article>
        )) : <p className="text-slate-700">اكتب موضوعًا أو اختر نقطة بداية. راجع المقترحات قبل استخدامها في التحرير.</p>}
      </div>
      <form className="space-y-3 border-t border-slate-200 p-4" onSubmit={event => { event.preventDefault(); void send(); }}>
        <div role="group" aria-label="نوع المقترحات" className="flex flex-wrap gap-1.5">
          {prompts[workspace].map(item => <button key={item.intent} type="button" aria-pressed={mode === item.intent} disabled={busy}
            onClick={() => {
              setMode(item.intent);
              if (!draft.trim()) setDraft(item.starter + ' ');
              composer.current?.focus();
            }}
            className={control + ' aria-pressed:bg-blue-50 aria-pressed:text-blue-800'}>
            {item.label}
          </button>)}
        </div>
        {replyTo && <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-700">
          <span>سيُرفق مضمون الردّ المختار بطلب المتابعة.</span>
          <button className="inline-flex min-h-11 items-center gap-1 text-blue-700 hover:underline" type="button" disabled={busy} onClick={() => setReplyTo(null)}>
            <X size={14} aria-hidden="true" />إلغاء الإرفاق
          </button>
        </div>}
        <label className="grid gap-1 text-sm font-semibold text-slate-900">
          طلبك للمساعد
          <textarea ref={composer} value={draft} onChange={event => setDraft(event.target.value)} disabled={busy} rows={3} maxLength={maxText}
            className="min-h-24 w-full resize-y rounded-lg border border-slate-300 bg-white px-3 py-2 text-base font-normal"
            placeholder="اكتب الموضوع أو السؤال الذي تودّ العمل عليه…" />
        </label>
        {published.length > 0 && <fieldset className="space-y-2 rounded-lg border border-slate-200 px-3 pb-2 text-sm">
          <legend className="px-1 font-semibold text-slate-900">مقتطفات الأخبار المنشورة</legend>
          <ul className="space-y-2">
            {published.map(item => <li key={item.id} className="wrap-anywhere">
              <strong className="text-slate-900">{item.publishedExcerpt!.title}</strong>
              <p className="text-slate-700">{item.publishedExcerpt!.text}</p>
            </li>)}
          </ul>
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-slate-900">
            <input type="checkbox" checked={confirmedEvidence === evidenceKey} disabled={!provider || busy}
              onChange={event => setConfirmedEvidence(event.target.checked ? evidenceKey : null)} />
            أوافق على إرسال هذه المقتطفات للمزوّد في هذا الطلب
          </label>
        </fieldset>}
        <p className="text-xs text-slate-600">يُرسل النص الذي تكتبه إلى المزوّد المحدّد عند الضغط على «إرسال». تجنّب إدخال البيانات الحساسة.</p>
        {!status && !failure && <p role="status" className="text-sm">جارٍ فحص اتصال المساعد…</p>}
        {route === null && <p role="status" className="text-sm">التوليد الخارجي لهذه الوظيفة غير متاح وفق إعدادات الخدمة.</p>}
        {route === undefined && status?.providers.length === 0 && <p role="status" className="text-sm">المحادثة تحتاج إلى مزوّد يُفعّله مسؤول النظام.</p>}
        {blocked && <p role="status" className="text-sm text-amber-800">الرصيد المتاح لهذا الحساب لا يسمح بطلب جديد حاليًا.</p>}
        {failure && <p role="alert" className="text-sm text-rose-700">{failure}</p>}
        <div className="flex flex-wrap gap-2">
          {busy
            ? <button type="button" className={control} onClick={stop}><Square size={15} aria-hidden="true" />إيقاف الانتظار</button>
            : <button type="submit" disabled={!draft.trim() || !provider || blocked}
                className="inline-flex min-h-11 items-center gap-2 rounded-lg bg-blue-700 px-4 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50">
                <Send size={16} aria-hidden="true" />إرسال
              </button>}
          {!status && failure && <button type="button" className={control} onClick={() => { setFailure(''); setReload(value => value + 1); }}>إعادة الاتصال</button>}
          {busy && <span role="status" className="self-center text-sm text-slate-700">جارٍ انتظار رد المساعد…</span>}
        </div>
      </form>
    </section>
  );
}
