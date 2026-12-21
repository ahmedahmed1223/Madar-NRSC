import { useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { AlertCircle, Copy, Sparkles } from 'lucide-react';
import { NewsCopilotFrame } from './NewsCopilotFrame';
import { CopilotTemplates } from './CopilotTemplates';
import { copilotInstructionLimit, copilotTemplateModes, type CopilotTemplateMode } from '../../shared/aiWorkspaceMemory';
import { apiFetch, ApiError } from '../../services/http';
import { createCopilotCaller, createCopilotStreamCaller } from '../../services/copilot';
import { plainText } from '../../shared/newsWorkflow';
import { createLocalProofreadReview } from '../../shared/aiLocalProofreadReview';
import type { AiStationQuotaNotice } from '../../shared/aiStationQuotaNotice';
import { sanitizeHtml } from '../../utils/sanitizeHtml';
import { buildCopilotRequest, copilotBodyLimit, type AiEditorPatch, type CopilotWorkspace } from '../../shared/aiReview';
import { checkEditorialStyleCompliance } from '../../shared/editorialStyleCheck';
import { apiService } from '../../services/api';
import { dataStore } from '../../services/dataStore';
import {
  askWorkspaceAssistant, currentWorkspaceAssistantScope, observeWorkspaceAssistantInvalidation,
  workspaceAssistantAvailable, workspaceAssistantFailure, type WorkspaceAnswer,
} from '../../services/workspaceAssistant';
import { AiEditComparison } from './AiEditComparison';
import { AiBroadcastFormatReview } from './AiBroadcastFormatReview';
import { FieldCommandPicker, FieldResultCard } from './AiFieldActions';
import { AiFieldDocument } from './AiFieldDocument';
import { policyActions, policyKinds, type EditorialRule } from '../../shared/aiEditorialPolicy';
import { commandsFor, fieldCommands, fieldRequest, fieldSuggestions, type FieldCommand, type FieldContext, type FieldOutput } from '../../shared/aiFieldCommands';
import type { BulletinTypeSettings } from '../../shared/bulletins';
import { changedEditorialFacts, editorialParagraphs, replaceEditorialParagraph } from './editorialParagraphReview';

const TEXT_MODES = (Object.keys(copilotTemplateModes) as CopilotTemplateMode[]).map(id => ({ id, label: copilotTemplateModes[id] }));
const PLANNING_MODES = [
  { id: 'IDEAS', label: 'أفكار وزوايا' },
  { id: 'QUESTIONS', label: 'أسئلة المقابلة' },
  { id: 'GUESTS', label: 'ضيوف مقترحون' },
] as const;
type TextMode = typeof TEXT_MODES[number]['id'];
type PlanningMode = typeof PLANNING_MODES[number]['id'];
type Mode = TextMode | PlanningMode;
type Provider = import('../../shared/aiReview').AiProviderId;
type Budget = {
  limit: number;
  remaining: number;
  resetsAt: string;
  blocked?: 'unverified-ledger' | 'unverified-cost';
  stationNotices?: AiStationQuotaNotice[];
};
const quotaResetFormat = new Intl.DateTimeFormat('ar', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' });
type ProviderStatus = {
  defaultProvider: Provider | null;
  providers: { id: Provider; model: string }[];
  featureProviders?: import('../../shared/aiServicePreferences').AiServiceFeatureStatus;
  featurePolicyRevision?: string;
  budget?: Budget;
};
type Suggestion = { title: string; reason: string };
type Result =
  | { type: 'TV_REWRITE'; title: string; summary: string; content: string }
  | { type: 'PROMPTER_POLISH'; paragraphs: string[]; polishedContent: string; breathWarnings: string[]; diacriticNotes: string[] }
  | { type: 'HEADLINES'; headlines: { title: string; type: string; strap: string }[] }
  | { type: 'ANCHOR_LEAD'; lead1: string; lead2: string }
  | { type: 'PROOFREAD'; notes: string[]; polishedContent: string }
  | { type: 'LOCAL_PROOFREAD'; review: NonNullable<ReturnType<typeof createLocalProofreadReview>> }
  | { type: PlanningMode; suggestions: Suggestion[] };
type EditorPatch = AiEditorPatch;

const REWRITE_FIELDS = [
  { field: 'title', label: 'العنوان' },
  { field: 'summary', label: 'الملخص' },
  { field: 'content', label: 'المتن' },
] as const;
type RewriteField = typeof REWRITE_FIELDS[number]['field'];
const staleEdit = 'تغيّرت نسخة التحرير. أعد توليد المقترح للنسخة الحالية.';

const PROVIDER_NAMES: Record<Provider, string> = { gemini: 'Gemini API', openai: 'OpenAI', openrouter: 'OpenRouter', anthropic: 'Anthropic', deepseek: 'DeepSeek', ollama: 'Ollama', custom: 'اتصال مخصّص', 'google-account': 'Gemini عبر Google' };
const control = 'min-h-11 rounded-lg border border-slate-300 bg-white px-3 text-sm text-slate-800 disabled:opacity-50';
const action = 'min-h-11 rounded-lg bg-blue-700 px-3 text-sm font-bold text-white hover:bg-blue-800 disabled:opacity-50 aria-disabled:opacity-50';
const resultPanel = 'space-y-3 rounded-xl border border-slate-200 p-3';
const isPlanning = (mode: Mode | FieldOutput['type']): mode is PlanningMode => PLANNING_MODES.some(option => option.id === mode);

interface Props {
  isOpen: boolean;
  fields?: {
    context: FieldContext;
    initial?: FieldCommand;
    questionBrief?: string;
    hasStrap?: boolean;
    wpm?: number;
    previous: (command: FieldCommand) => string;
    apply: (command: FieldCommand, value: string) => void;
  };
  sidePanel?: boolean;
  scriptOnly?: boolean;
  scriptToolRef?: React.Ref<(mode: CopilotTemplateMode, fullDiacritics?: boolean) => boolean>;
  onAddStrap?: (text: string) => void;
  onUseIdea?: (text: string) => void;
  sources?: React.ReactNode;
  initialParagraph?: { index: number; html: string };
  onClose: () => void;
  currentTitle: string;
  currentShortTitle?: string;
  headlineTarget?: 'title' | 'shortTitle';
  currentSummary?: string;
  currentContent?: string;
  planningOnly?: boolean;
  workspace?: CopilotWorkspace;
  initialMode?: Mode;
  initialInstruction?: string;
  /** Opens prompter polish with complete vowelisation preselected. */
  initialFullDiacritics?: boolean;
  onApplyChanges?: (data: EditorPatch) => void;
  getEditorRevision?: () => string | null;
  readinessDraftId?: string;
  readinessSavedAt?: string;
  broadcastSettings?: BulletinTypeSettings;
  onUseQuestion?: (question: string) => void;
  onReviewQuestions?: (questions: string[]) => void;
}

function localResult(mode: TextMode, title: string, summary: string, html: string, revision: string | null): Result | null {
  const excerpt = (summary.trim() || plainText(html) || title).slice(0, 300);
  if (mode === 'PROOFREAD') {
    const review = createLocalProofreadReview(html, revision);
    return review && { type: 'LOCAL_PROOFREAD', review };
  }
  if (mode === 'PROMPTER_POLISH') return { type: 'PROMPTER_POLISH', paragraphs: [plainText(html)], polishedContent: html, breathWarnings: [], diacriticNotes: [] };
  if (mode === 'HEADLINES') {
    const firstLine = excerpt.split(/[\n.!؟]/).find(line => line.trim())?.trim() || excerpt;
    const headline = firstLine.length > 90 ? firstLine.slice(0, 90).replace(/\s+\S*$/, '') : firstLine;
    return { type: 'HEADLINES', headlines: [{ title: headline, type: 'من النص', strap: excerpt }] };
  }
  if (mode === 'ANCHOR_LEAD') return { type: 'ANCHOR_LEAD', lead1: excerpt, lead2: title.trim() !== excerpt ? title.trim() : '' };
  return { type: mode, title, summary: excerpt, content: html };
}

export function AiNewsCoPilotModal({ isOpen, ...props }: Props) {
  return isOpen ? <OpenCopilot {...props} /> : null;
}

type ReadinessAnswer = Extract<WorkspaceAnswer, { kind: 'editorial-draft-pre-review' }>;
const staleReadiness = 'تغيّرت نسخة المسودة. أعد فتح النسخة المحفوظة ثم حاول مجددًا.';

function readinessRevision(id: string, savedAt: string | undefined) {
  const scope = currentWorkspaceAssistantScope();
  const row = dataStore.confirmedRow('news', id);
  if (!savedAt || !scope || !row || row.d.deletedAt || row.d.status !== 'DRAFT' || row.d.updatedAt !== savedAt) return null;
  return { userId: scope.userId, dbId: scope.dbId, version: row.v };
}

function SavedDraftReadiness({ id, savedAt }: { id: string; savedAt?: string }) {
  const request = useRef<AbortController | null>(null);
  const [pinned] = useState(() => readinessRevision(id, savedAt));
  const isCurrent = () => {
    const latest = readinessRevision(id, savedAt);
    return !!pinned && latest?.version === pinned.version && latest.userId === pinned.userId && latest.dbId === pinned.dbId;
  };
  const [available, setAvailable] = useState(false);
  const [answer, setAnswer] = useState<ReadinessAnswer | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    const capability = new AbortController();
    void workspaceAssistantAvailable(capability.signal).then(enabled => {
      if (!capability.signal.aborted) setAvailable(enabled);
    });
    const invalidate = () => {
      request.current?.abort();
      request.current = null;
      setAnswer(null);
      setBusy(false);
      setError('');
    };
    const stop = observeWorkspaceAssistantInvalidation(listener => dataStore.subscribe(listener), invalidate);
    window.addEventListener('offline', invalidate);
    return () => {
      capability.abort();
      request.current?.abort();
      stop();
      window.removeEventListener('offline', invalidate);
    };
  }, []);
  async function check() {
    if (!pinned || !isCurrent() || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setAnswer(null);
    setError('');
    setBusy(true);
    try {
      const result = await askWorkspaceAssistant('ما الذي ينقص المسودة قبل المراجعة', { newsId: id }, controller.signal);
      if (controller.signal.aborted) return;
      if (!isCurrent() || result.kind !== 'editorial-draft-pre-review' || result.sources.length !== 1 ||
        result.sources[0].id !== id || result.sources[0].revision !== pinned.version) {
        setError(staleReadiness);
        return;
      }
      setAnswer(result);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(workspaceAssistantFailure(cause) === 'stale' ? staleReadiness : 'المسودة غير متاحة للفحص الآن.');
      }
    } finally {
      if (request.current === controller) {
        request.current = null;
        setBusy(false);
      }
    }
  }
  if (!available || !isCurrent()) return null;
  return <section className={resultPanel} aria-label="فحص ما قبل المراجعة">
    <p className="text-sm text-slate-700">يفحص شروط النسخة المحفوظة داخل مدار دون إرسالها إلى مزوّد. لا يغيّر المسودة أو حالتها.</p>
    <button type="button" className={control} disabled={busy} onClick={() => void check()}>
      {busy ? 'جارٍ فحص المسودة…' : 'فحص المسودة المحفوظة'}
    </button>
    {error && <p role="status" className="text-sm text-amber-800">{error}</p>}
    {answer && <div role="status" className="space-y-1 text-sm text-slate-700">
      <p className="font-semibold">{answer.message}</p>
      {!answer.transitionPermitted && <p>حسابك غير مخوّل بإرسال هذه المسودة إلى المراجعة.</p>}
      <p>{answer.limitation}</p>
      <p>النسخة المحفوظة: {answer.sources[0].revision}</p>
    </div>}
  </section>;
}

function OpenCopilot({
  scriptToolRef, onAddStrap, onUseIdea, fields,
  onClose, currentTitle, currentShortTitle = '', headlineTarget, currentSummary = '', currentContent = '', planningOnly,
  initialMode = planningOnly ? 'QUESTIONS' : 'TV_REWRITE', initialInstruction = '', initialFullDiacritics = false, onApplyChanges, onUseQuestion, onReviewQuestions, getEditorRevision,
  readinessDraftId, readinessSavedAt, workspace, broadcastSettings, sidePanel, scriptOnly, sources, initialParagraph,
}: Omit<Props, 'isOpen'>) {
  const [mode, setMode] = useState<Mode>(initialMode);
  const [command, setCommand] = useState(fields?.initial);
  const commands = fields ? commandsFor(fields.context, !!fields.hasStrap) : [];
  const activeCommand = command && commands.includes(command) ? command : undefined;
  const requestMode = activeCommand ? fieldCommands[activeCommand].mode : mode;
  const [duration, setDuration] = useState(30);
  const [fieldReview, setFieldReview] = useState<{ command: FieldCommand; suggestions: string[]; previous: string }>();
  const [status, setStatus] = useState<ProviderStatus | null>(null);
  const [budgetCheckFailed, setBudgetCheckFailed] = useState<'ledger' | 'cost' | null>(null);
  const [statusError, setStatusError] = useState(false);
  const [reload, setReload] = useState(0);
  const [chosenProvider, setProvider] = useState<Provider | ''>('');
  const [tone, setTone] = useState('NEUTRAL_FORMAL');
  const [fullDiacritics, setFullDiacritics] = useState(initialFullDiacritics);
  const [briefTitle, setBriefTitle] = useState(currentTitle);
  const [brief, setBrief] = useState('');
  const [questionBrief, setQuestionBrief] = useState(fields?.questionBrief ?? '');
  const activeBrief = activeCommand ? questionBrief : brief;
  const [instructions, setInstructions] = useState<Partial<Record<Mode, string>>>({ [initialMode]: initialInstruction });
  const instruction = instructions[mode] ?? '';
  const setInstruction = (value: string) => setInstructions(previous => ({ ...previous, [mode]: value }));
  const [selectedParagraph, setSelectedParagraph] = useState(initialParagraph);
  useEffect(() => {
    setMode(initialMode);
    setCommand(fields?.initial);
    setFieldReview(undefined);
    setInstructions({ [initialMode]: initialInstruction });
    setSelectedParagraph(initialParagraph);
    setFullDiacritics(initialFullDiacritics);
  }, [initialMode, initialInstruction, initialParagraph, initialFullDiacritics, fields?.initial]);
  const [paragraphGoal, setParagraphGoal] = useState('');
  const paragraphs = useMemo(() => editorialParagraphs(currentContent), [currentContent]);
  const paragraph = !command && mode === 'PROOFREAD' && selectedParagraph
    ? paragraphs.find(item => item.index === selectedParagraph.index && item.html === selectedParagraph.html) : undefined;
  // A changed selection must never widen a paragraph request to the entire article.
  const invalidParagraph = !command && mode === 'PROOFREAD' && !!selectedParagraph && !paragraph;
  const [broadcastReview, setBroadcastReview] = useState<{ title: string; summary: string; content: string; revision: string }>();
  const [localOnly, setLocalOnly] = useState(false);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<Result | null>(null);
  const [notices, setNotices] = useState<EditorialRule[]>([]);
  const [local, setLocal] = useState(false);
  const [fallbackUsed, setFallbackUsed] = useState(false);
  const [lastFeedbackMeta, setLastFeedbackMeta] = useState<{ feature: string; provider: string; model?: string } | null>(null);
  const [error, setError] = useState('');
  const responseStart = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!result && !fieldReview && !error) return;
    const node = responseStart.current;
    const scroll = node?.closest<HTMLElement>('[data-assistant-scroll]');
    if (node && scroll) scroll.scrollTop += node.getBoundingClientRect().top - scroll.getBoundingClientRect().top - 8;
  }, [result, fieldReview, error]);
  const [copyStatus, setCopyStatus] = useState('');
  const [verifiedGuests, setVerifiedGuests] = useState<Set<number>>(() => new Set());
  const [selectedQuestions, setSelectedQuestions] = useState<number[]>([]);
  const request = useRef<AbortController | null>(null);
  const [callCopilot] = useState(createCopilotCaller);
  const [callCopilotStream] = useState(createCopilotStreamCaller);
  const [chosenProof, setChosenProof] = useState<number[]>([]);
  const [chosenRewrite, setChosenRewrite] = useState<RewriteField[]>([]);
  const revision = () => getEditorRevision ? getEditorRevision() : 'modal-local';
  const reviewRevision = useRef<string | null>(null);
  const reviewBody = useRef('');
  const reviewParagraph = useRef<typeof paragraph>(undefined);
  const snapshot = useRef({ title: '', shortTitle: '', summary: '', content: '' });
  const planning = isPlanning(requestMode);
  const localProofreading = !command && localOnly && mode === 'PROOFREAD';
  const route = status?.featureProviders?.[requestMode];
  const provider = route === null ? '' : route?.provider ?? chosenProvider;
  const canSendExternally = !localOnly && !!provider;
  const stationNotices = status?.budget?.stationNotices ?? [];
  const externalCostBlocked = canSendExternally && (budgetCheckFailed === 'cost' || status?.budget?.blocked === 'unverified-cost');
  const externalBudgetBlocked = canSendExternally && (budgetCheckFailed === 'ledger' || status?.budget?.blocked === 'unverified-ledger');
  const budgetExhausted = canSendExternally && status?.budget?.remaining === 0 && !externalBudgetBlocked && !externalCostBlocked;
  const validInput = planning ? !!(activeBrief.trim() || briefTitle.trim()) : requestMode === 'PROOFREAD' || requestMode === 'PROMPTER_POLISH'
    ? !!plainText(currentContent) : !!(currentTitle.trim() || currentSummary.trim() || plainText(currentContent));
  const waitingForProvider = !localOnly && !!status?.providers.length && !provider;
  const guidance = paragraph && !localOnly ? [paragraphGoal, instruction].filter(Boolean).join('؛ ') : instruction;
  const tooLong = !command && canSendExternally && !planning && guidance.trim().length > copilotInstructionLimit;
  const truncatedEdit = !localOnly && ['PROOFREAD', 'PROMPTER_POLISH', 'TV_REWRITE', 'BROADCAST_FORMAT', 'LOWER_THIRDS'].includes(requestMode)
    && plainText(paragraph?.html ?? currentContent).length > copilotBodyLimit;
  const invalidDuration = activeCommand === '/اختصار-للهواء' && (!Number.isInteger(duration) || duration < 10 || duration > 300);
  const canGenerate = (!command || (!!activeCommand && canSendExternally && !invalidDuration)) &&
    !truncatedEdit && !tooLong && !invalidParagraph && validInput && (localOnly || route !== null) && !waitingForProvider && (localOnly || !!status) && (!planning || canSendExternally) && !budgetExhausted && !externalBudgetBlocked && !externalCostBlocked;

  const stylebook = useMemo(() => {
    try { return apiService.getSettings()?.editorialPublishing?.stylebook; }
    catch { return undefined; }
  }, []);
  const styleReport = useMemo(() => {
    if (!result || !stylebook) return null;
    if (result.type === 'TV_REWRITE') return checkEditorialStyleCompliance(plainText(result.content), stylebook);
    if (result.type === 'PROOFREAD' || result.type === 'PROMPTER_POLISH') {
      return checkEditorialStyleCompliance(plainText(result.polishedContent), stylebook);
    }
    return null;
  }, [result, stylebook]);

  const sendFeedback = (outcome: 'applied' | 'edited' | 'dismissed') => {
    if (!lastFeedbackMeta) return;
    const payload = { ...lastFeedbackMeta, outcome };
    setLastFeedbackMeta(null);
    void apiFetch('/api/v1/ai/feedback', { method: 'POST', json: payload }).catch(() => undefined);
  };

  const handleClose = () => {
    sendFeedback('dismissed');
    onClose();
  };

  useEffect(() => {
    const abort = new AbortController();
    setStatusError(false);
    setStatus(null);
    setBudgetCheckFailed(null);
    const statusPath = '/api/v1/ai/status' + (workspace ? '?workspace=' + workspace : '');
    void apiFetch<ProviderStatus>(statusPath, { signal: abort.signal }).then(data => {
      if (abort.signal.aborted) return;
      setStatus(data);
      setProvider(current => data.providers.some(item => item.id === current) ? current : data.defaultProvider || '');
    }).catch(() => {
      if (!abort.signal.aborted) setStatusError(true);
    });
    return () => abort.abort();
  }, [reload, workspace]);

  useEffect(() => () => request.current?.abort(), []);

  const clearResult = () => {
    setResult(null);
    setNotices([]);
    setFieldReview(undefined);
    setFallbackUsed(false);
    setError('');
    setCopyStatus('');
    setVerifiedGuests(new Set());
    setSelectedQuestions([]);
    setChosenProof([]);
    setChosenRewrite([]);
  };

  useImperativeHandle(scriptToolRef, () => (next, nextFull) => {
    if (request.current || busy || !scriptOnly || workspace !== 'newsroom') return false;
    if (command || mode !== next || fullDiacritics !== Boolean(nextFull)) {
      clearResult();
      setCommand(undefined);
      setMode(next);
      setFullDiacritics(Boolean(nextFull));
    }
    return true;
  });

  const generate = async () => {
    if (request.current || !canGenerate) return;
    clearResult();
    const checkRevision = !planning || !!activeCommand;
    const draftRevision = checkRevision ? revision() : null;
    if (checkRevision && !draftRevision) {
      setError(staleEdit);
      return;
    }
    reviewRevision.current = draftRevision;
    reviewBody.current = currentContent;
    reviewParagraph.current = paragraph;
    const reviewedContent = paragraph?.html ?? currentContent;
    snapshot.current = { title: currentTitle, shortTitle: currentShortTitle, summary: currentSummary, content: reviewedContent };
    const previous = activeCommand && fields ? fields.previous(activeCommand) : '';
    const payload = activeCommand ? fieldRequest(activeCommand, provider, localOnly, planning
      ? { title: briefTitle, content: activeBrief }
      : { title: currentTitle, summary: currentSummary, content: reviewedContent }, duration)
      : buildCopilotRequest({ mode, provider, localOnly, ...(planning
      ? { title: briefTitle, content: brief }
      : { title: currentTitle, summary: currentSummary, content: reviewedContent, instruction: guidance, tone, ...(fullDiacritics ? { diacritics: 'full' as const } : {}) }) });
    if (!payload) {
      if (activeCommand) return;
      if (!isPlanning(mode)) {

        const localAnswer = localResult(mode, currentTitle, currentSummary, reviewedContent, reviewRevision.current);
        if (!localAnswer) { setError('تعذر تدقيق هذه النسخة محليًا. تحقّق من سياق التحرير أو قلّل طول النص.'); return; }
        setResult(localAnswer);
        setLocal(true);
      }
      return;
    }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setLocal(false);
    try {
      const requestBody = { ...payload, workspace, featurePolicyRevision: status?.featurePolicyRevision };
      const streamable = requestMode === 'PROMPTER_POLISH';
      type Response = { data: Result | FieldOutput; budget?: Budget; fallbackUsed?: boolean; editorialNotices?: EditorialRule[] };
      let response: Response;
      if (streamable) {
        try {
          response = await callCopilotStream<{ data: Result; budget?: Budget; fallbackUsed?: boolean }>(
            requestBody,
            controller.signal,
          );
        } catch (streamError) {
          if (controller.signal.aborted || (streamError instanceof ApiError && streamError.status >= 400 && streamError.status < 500)) {
            throw streamError;
          }
          response = await callCopilot<{ data: Result; budget?: Budget; fallbackUsed?: boolean }>(
            requestBody,
            controller.signal,
          );
        }
      } else {
        response = await callCopilot<Response>(
          requestBody,
          controller.signal,
        );
      }
      if (controller.signal.aborted) return;
      if (response.data?.type !== requestMode) throw new Error('تعذر قراءة المقترح');
      if (response.budget) setStatus(current => current ? { ...current, budget: response.budget } : current);
      if (checkRevision && revision() !== draftRevision) {
        setError(staleEdit);
        return;
      }
      const modelName = route?.model ?? status?.providers.find(p => p.id === provider)?.model;
      setFallbackUsed(response.fallbackUsed === true);
      setNotices(response.editorialNotices ?? []);
      setLastFeedbackMeta({ feature: requestMode, provider: provider || 'unknown', ...(modelName ? { model: modelName } : {}) });
      if (activeCommand) {
        const suggestions = fieldSuggestions(activeCommand, response.data as FieldOutput);
        if (!suggestions.length) throw new Error('لم تُرجع الخدمة نصًا لهذا الحقل. راجع المادة أو جرّب مجددًا.');
        setFieldReview({ command: activeCommand, suggestions, previous });
      } else setResult(response.data as Result);
    } catch (cause) {
      if (!controller.signal.aborted) {
        if (cause instanceof ApiError && cause.code === 'AI_COST_UNVERIFIED') {
          setBudgetCheckFailed('cost');
          return;
        }
        if (cause instanceof ApiError && cause.code === 'AI_BUDGET_UNVERIFIED') {
          setBudgetCheckFailed('ledger');
          return;
        }
        if (cause instanceof ApiError && cause.code === 'AI_DAILY_BUDGET') {
          setStatus(current => current?.budget ? { ...current, budget: { ...current.budget, remaining: 0 } } : current);
        }
        if (cause instanceof ApiError && ['AI_SCOPED_BUDGET', 'AI_FEATURE_ROUTE_CONFLICT', 'AI_SERVICE_SETTINGS_CHANGED',
          'AI_FEATURE_DISABLED', 'AI_PROVIDER_DISABLED'].includes(cause.code ?? '')) setReload(value => value + 1);
        setError(cause instanceof Error ? cause.message : 'تعذر توليد المقترحات');
      }
    } finally {
      if (!controller.signal.aborted) { request.current = null; setBusy(false); }
    }
  };

  const stale = (fieldReview || (result && !('suggestions' in result))) && (
    snapshot.current.title !== currentTitle || snapshot.current.shortTitle !== currentShortTitle || snapshot.current.summary !== currentSummary || reviewBody.current !== currentContent
    || (!!fieldReview && !!activeCommand && fields?.previous(activeCommand) !== fieldReview.previous)
  );
  const selectedProofHtml = !stale && result?.type === 'LOCAL_PROOFREAD'
    ? result.review.apply(chosenProof, snapshot.current.content, revision()) : null;
  const amendedFacts = result?.type === 'PROOFREAD' ? changedEditorialFacts(plainText(snapshot.current.content), plainText(result.polishedContent)) : [];
  const scopeChanged = (!!fieldReview || (!!result && !('suggestions' in result))) && revision() !== reviewRevision.current;
  const rewriteOptions = result?.type === 'TV_REWRITE'
    ? REWRITE_FIELDS.filter(({ field }) => (!scriptOnly || field !== 'summary') && result[field] && result[field] !== snapshot.current[field])
    : [];
  const applyUnavailable = !!stale || scopeChanged || !onApplyChanges;
  const apply = (patch: EditorPatch) => {
    if (stale || !onApplyChanges) return;
    if (revision() !== reviewRevision.current) {
      clearResult();
      setError(staleEdit);
      return;
    }
    let next = patch.content;
    const pinnedParagraph = reviewParagraph.current;
    if (pinnedParagraph && next !== undefined) {
      const changed = replaceEditorialParagraph(currentContent, pinnedParagraph.index, pinnedParagraph.html, plainText(next));
      if (changed === null) { setError(staleEdit); return; }
      next = changed;
    }
    sendFeedback(result?.type === 'TV_REWRITE' && chosenRewrite.length > 0 && chosenRewrite.length < rewriteOptions.length ? 'edited' : 'applied');
    onApplyChanges(next === undefined ? patch : { ...patch, content: sanitizeHtml(next) });
    onClose();
  };
  const copy = async (value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopyStatus('نُسخ المقترح.');
    } catch {
      setCopyStatus('تعذر النسخ. يمكنك تحديد النص ونسخه.');
    }
  };

  if (broadcastReview && onApplyChanges) {
    const current = () => revision() === broadcastReview.revision && currentContent === broadcastReview.content &&
      currentTitle === broadcastReview.title && currentSummary === broadcastReview.summary;
    return <NewsCopilotFrame sidePanel={sidePanel} onClose={handleClose} title="قوالب الصياغة للبث">
      <div className="space-y-3">
        <button type="button" className={control + ' px-3'} onClick={() => setBroadcastReview(undefined)}>العودة إلى المساعد</button>
        <AiBroadcastFormatReview original={broadcastReview} settings={broadcastSettings} stylebook={stylebook} current={current} onApply={patch => {
          if (!current()) return;
          sendFeedback('applied');
          onApplyChanges(patch.content === undefined ? patch : { ...patch, content: sanitizeHtml(patch.content) });
          onClose();
        }} />
      </div>
    </NewsCopilotFrame>;
  }

  const modes = planningOnly ? PLANNING_MODES : scriptOnly
    ? workspace === 'programmes' ? TEXT_MODES.filter(option => option.id === 'PROMPTER_POLISH') : TEXT_MODES
    : [...TEXT_MODES, ...PLANNING_MODES];
  return <NewsCopilotFrame sidePanel={sidePanel} sources={sources} onClose={handleClose}
    title={planningOnly ? 'المساعد الذكي لإعداد الحلقة' : scriptOnly ? 'مساعد نص المذيع' : 'المساعد التحريري الذكي لغرفة الأخبار'}>
    <div className="space-y-4">
      {!command && <div className="flex flex-wrap gap-2" role="group" aria-label="خيارات المساعد">
        {modes.map(option =>
          <button key={option.id} type="button" disabled={busy} aria-pressed={mode === option.id} className={mode === option.id ? action : control}
            onClick={() => { setMode(option.id); clearResult(); }}>{option.label}</button>)}
        {!planningOnly && !scriptOnly && onApplyChanges && <button type="button" disabled={busy} className={control} onClick={() => {
          const pinned = revision();
          if (!pinned) { setError(staleEdit); return; }
          setBroadcastReview({ title: currentTitle, summary: currentSummary, content: currentContent, revision: pinned });
        }}>قوالب الصياغة للبث</button>}
      </div>}
      {fields && !selectedParagraph && <FieldCommandPicker options={commands} active={activeCommand} busy={busy}
        onChoose={next => { clearResult(); setCommand(next); }} />}
      {(fields || workspace) && <AiFieldDocument workspace={workspace ?? (fields?.context === 'question' ? 'programmes' : 'newsroom')} />}
      {!command && !planningOnly && readinessDraftId && <SavedDraftReadiness key={JSON.stringify([readinessDraftId, readinessSavedAt])}
        id={readinessDraftId} savedAt={readinessSavedAt} />}
      {!command && !isPlanning(mode) && !localOnly && <CopilotTemplates mode={mode} instruction={instruction} busy={busy}
        onUse={text => { setInstruction(text); clearResult(); }} />}
      {invalidParagraph && <p role="alert" className="text-sm font-semibold text-amber-800">تغيّرت الفقرة. اختر نطاق المراجعة من جديد.</p>}
      {!command && mode === 'PROOFREAD' && (paragraphs.length > 0 || invalidParagraph) && <div className={sidePanel ? 'grid gap-2' : 'grid gap-3 sm:grid-cols-2'}>
        <label className="grid gap-1 text-sm font-semibold">نطاق مراجعة النص
          <select className={control + ' min-w-0 max-w-full'} disabled={busy} value={invalidParagraph ? 'stale' : paragraph?.index ?? ''} onChange={event => {
            setSelectedParagraph(paragraphs.find(item => String(item.index) === event.target.value));
            clearResult();
          }}>
            {invalidParagraph && <option value="stale" disabled>أعد اختيار الفقرة</option>}
            <option value="">{scriptOnly ? 'نص المذيع كاملًا' : 'متن الخبر كاملًا'}</option>
            {paragraphs.map((item, index) => <option key={item.index} value={item.index}>فقرة {index + 1} · {item.text.slice(0, 56)}</option>)}
          </select>
        </label>
        {paragraph && !localOnly && <label className="grid gap-1 text-sm font-semibold">هدف مراجعة الفقرة
          <select className={control} disabled={busy} value={paragraphGoal} onChange={event => { setParagraphGoal(event.target.value); clearResult(); }}>
            <option value="">تدقيق لغوي وأسلوبي</option>
            <option value="اختصر الفقرة مع الحفاظ على الحقائق والاقتباسات.">اختصار مع حفظ الحقائق</option>
            <option value="أعد صياغة الفقرة بوضوح مع الحفاظ على الحقائق والاقتباسات.">صياغة أوضح</option>
          </select>
        </label>}
      </div>}
      <label className="flex min-h-11 items-center gap-2 text-sm font-bold text-slate-800">
        <input type="checkbox" className="size-4 accent-blue-700" checked={localOnly} disabled={busy}
          onChange={event => { setLocalOnly(event.target.checked); clearResult(); }} />
        إبقاء المحتوى الحساس على هذا الجهاز
      </label>
      {localOnly && <p role="status" className="text-sm text-slate-700">{command ? 'أوامر الحقول تتطلب مزوّدًا. لم تُرسل المادة.' : localProofreading
        ? (scriptOnly ? 'يفحص نص المذيع على هذا الجهاز ولا يرسله إلى مزوّد.' : 'يفحص متن الخبر على هذا الجهاز ولا يرسله إلى مزوّد.')
        : 'يعمل التدقيق والقالب المحلي في المحرر. إعداد الأفكار والأسئلة والضيوف يتطلب الإرسال إلى مزوّد.'}</p>}
      {!localOnly && route && <p className="text-sm font-semibold" role="status">مزوّد هذه الوظيفة · {PROVIDER_NAMES[route.provider]} · <bdi>{route.model}</bdi></p>}
      {!localOnly && route === null && <p className="text-sm text-slate-600" role="status">التوليد الخارجي لهذه الوظيفة غير متاح وفق إعدادات الخدمة.</p>}
      {!localProofreading && route === undefined && status && status.providers.length > 0 && <label className="block space-y-1 text-sm font-semibold">
        <span>مزوّد الذكاء الاصطناعي</span>
        <select aria-label="مزوّد الذكاء الاصطناعي" className={control + ' block max-w-full'} value={provider} disabled={busy || localOnly}
          onChange={event => { setProvider(event.target.value as Provider); clearResult(); }}>
          <option value="" disabled>اختر المزوّد</option>
          {status.providers.map(item => <option key={item.id} value={item.id}>{PROVIDER_NAMES[item.id]} · {item.model}</option>)}
        </select>
      </label>}
      {!localProofreading && route === undefined && status?.providers.length === 0 && <p role="status" className="text-sm text-slate-600">
        يحتاج الاقتراح عبر الإنترنت إلى مزوّد مفعّل على الخادم. يبقى التدقيق والقالب المحلي متاحين في محرر الأخبار.
      </p>}
      {!localProofreading && statusError && <div className="flex flex-wrap items-center gap-2 text-sm">
        <p role="alert">تعذر تحميل المزوّدين.</p>
        <button type="button" className={control} onClick={() => setReload(value => value + 1)}>إعادة المحاولة</button>
      </div>}
      {!localProofreading && !status && !statusError && <p role="status" className="text-sm text-slate-600">جارٍ تحميل المزوّدين…</p>}
      {externalCostBlocked || externalBudgetBlocked ? <p role="status" className="text-sm text-amber-800">
        {externalCostBlocked ? 'تعذّر تحديد تكلفة محاولة المساعد وفق سياسة النظام.' : 'تعذّر التحقق من رصيد المساعد. راجع مسؤول النظام.'}
        {!planningOnly && ' يمكنك متابعة التدقيق محليًا.'}
      </p> : canSendExternally && status?.budget && <p role="status" className="text-xs text-slate-600">
        طلبات هذا الحساب المتبقية اليوم: <b>{status.budget.remaining} من {status.budget.limit}</b>. يتجدد الحد عند منتصف الليل بالتوقيت العالمي.
      </p>}
      {!localOnly && stationNotices.length > 0 && <div role="status" className="space-y-1 text-sm text-amber-800">
        {stationNotices.map(notice => <p key={notice.period + notice.resetsAt}>
          بلغت محطتك الحد {notice.period === 'daily' ? 'اليومي' : 'الشهري'} لطلبات المساعد. يتجدد في{' '}
          <time dateTime={notice.resetsAt}>{quotaResetFormat.format(new Date(notice.resetsAt))}</time> UTC.
        </p>)}
      </div>}
      {planning ? <>
        <label className="block space-y-1 text-sm font-semibold">
          <span>عنوان الموضوع للمساعد</span>
          <input aria-label="عنوان الموضوع للمساعد" value={briefTitle} disabled={busy} maxLength={500} className={control + ' block w-full'}
            onChange={event => { setBriefTitle(event.target.value); clearResult(); }} />
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>موجز الموضوع للمساعد</span>
          <textarea aria-label="موجز الموضوع للمساعد" dir="auto" value={activeBrief} disabled={busy} maxLength={8000} rows={4} className={control + ' block w-full py-2'}
            onChange={event => { (activeCommand ? setQuestionBrief : setBrief)(event.target.value); clearResult(); }} placeholder="مثلاً زاوية التغطية أو تخصص الضيف المطلوب" />
        </label>
      </> : !command && !localProofreading && <div className={sidePanel ? 'grid gap-2' : 'grid gap-3 sm:grid-cols-2'}>
        <label className="block space-y-1 text-sm font-semibold">
          <span>نبرة التحرير</span>
          <select aria-label="نبرة التحرير" disabled={busy || !canSendExternally || mode === 'PROOFREAD' || mode === 'PROMPTER_POLISH'} className={control + ' block w-full'} value={tone} onChange={event => { setTone(event.target.value); clearResult(); }}>
            <option value="NEUTRAL_FORMAL">أسلوب إخباري رصين</option>
            <option value="URGENT">تغطية عاجلة وميدانية</option>
            <option value="ANALYTICAL">قراءة تحليلية معمقة</option>
            <option value="HUMAN_INTEREST">قصة إنسانية مشوقة</option>
          </select>
        </label>
        <label className="block space-y-1 text-sm font-semibold">
          <span>توجيه تحريري اختياري</span>
          <textarea aria-label="توجيه تحريري اختياري" className={control + ' block w-full py-2'} rows={2} value={instruction} maxLength={copilotInstructionLimit} disabled={busy || localOnly}
            onChange={event => { setInstruction(event.target.value); clearResult(); }} placeholder="مثلاً اختصر الجمل الطويلة" />
        </label>
      </div>}
      {activeCommand === '/اختصار-للهواء' && <label className="grid gap-1 text-sm font-semibold">مدة القراءة المطلوبة بالثواني
        <input dir="ltr" className={control} type="number" min="10" max="300" disabled={busy} value={duration || ''}
          onChange={event => { setDuration(Number(event.target.value)); clearResult(); }} />
        {invalidDuration && <span role="alert">اختر عددًا صحيحًا من 10 إلى 300 ثانية.</span>}
      </label>}
      {!command && mode === 'PROMPTER_POLISH' && !localProofreading && <fieldset className="space-y-1 text-sm">
        <legend className="font-semibold">مستوى التشكيل</legend>
        <div className="flex flex-wrap gap-x-4">
          <label className="inline-flex min-h-11 items-center gap-2"><input type="radio" name="copilot-diacritics" className="size-4 accent-blue-700" checked={!fullDiacritics} disabled={busy}
            onChange={() => { setFullDiacritics(false); clearResult(); }} /> انتقائي للكلمات الملتبسة والأعلام</label>
          <label className="inline-flex min-h-11 items-center gap-2"><input type="radio" name="copilot-diacritics" className="size-4 accent-blue-700" checked={fullDiacritics} disabled={busy || !canSendExternally}
            onChange={() => { setFullDiacritics(true); clearResult(); }} /> تشكيل كامل لكل الكلمات</label>
        </div>
        {fullDiacritics && <p className="text-xs text-slate-700">يضيف الحركات فقط دون تغيير الكلمات. راجع المقارنة قبل التطبيق.</p>}
      </fieldset>}
      {tooLong && <p role="alert" className="text-sm text-rose-800">اختصر التوجيه مع هدف الفقرة إلى {copilotInstructionLimit} حرفًا قبل التوليد.</p>}
      {truncatedEdit && <p role="alert" className="text-sm text-amber-800">يتجاوز النص حدّ المعالجة البالغ ١٢٬٠٠٠ حرف. قسّم النص قبل التوليد لتفادي فقدان نهايته.</p>}
      {!command && !canSendExternally && !localOnly && !planning && instruction && <p role="status" className="text-xs text-slate-700">التوليد المحلي لا يستخدم التوجيه المخصّص.</p>}
      {command && !validInput && <p role="status" className="text-sm">أضف مادة يستند إليها المقترح أولًا.</p>}
      {canSendExternally && !invalidParagraph && !externalBudgetBlocked && provider && <p className="text-xs text-slate-700">
        عند التوليد يُرسل إلى {PROVIDER_NAMES[provider]} {planning ? 'عنوان الموضوع والموجز المدخلان.' : activeCommand
          ? (requestMode === 'HEADLINES' || requestMode === 'ANCHOR_LEAD'
            ? 'العنوان والملخص أو مقتطف من المتن عند غياب الملخص.'
            : scriptOnly ? 'عنوان القصة ونص المذيع.' : 'العنوان والملخص والمتن كنص.')
          : mode === 'PROOFREAD' || mode === 'PROMPTER_POLISH'
          ? (paragraph ? 'الفقرة المحددة والتوجيه الاختياري.' : scriptOnly ? 'نص المذيع والتوجيه الاختياري.' : 'متن الخبر كنص والتوجيه الاختياري.') : mode === 'TV_REWRITE'
            ? (scriptOnly ? 'عنوان القصة ونص المذيع والنبرة والتوجيه الاختياري.' : 'العنوان والملخص والمتن كنص والنبرة والتوجيه الاختياري.')
            : scriptOnly ? 'عنوان القصة ومقتطف من نص المذيع والنبرة والتوجيه الاختياري.'
              : 'العنوان والملخص أو مقتطف موجز من المتن عند غياب الملخص، والنبرة والتوجيه الاختياري.'}
      </p>}
      <button type="button" aria-disabled={busy || undefined} disabled={!busy && !canGenerate} onClick={() => void generate()} className={action + ' inline-flex items-center gap-2'}>
        <Sparkles size={16} aria-hidden="true" />{busy ? 'جارٍ توليد المقترحات…' : command ? 'توليد سريع' : localProofreading ? 'فحص النص محليًا' : 'توليد المقترحات'}
      </button>
      {(error || result || fieldReview) && <div ref={responseStart} />}
      {error && <p role="alert" className="flex gap-2 text-sm text-rose-700"><AlertCircle size={16} aria-hidden="true" />{error}</p>}
      {copyStatus && <p role="status" className="text-sm text-slate-600">{copyStatus}</p>}
      {fallbackUsed && (result || fieldReview) && <p role="status" className="rounded-lg border border-amber-200 bg-amber-50 px-2.5 py-1 text-xs font-semibold text-amber-900">
        تم التوليد عبر مزوّد احتياطي تلقائيًا بعد تعذّر المزوّد الأساسي.
      </p>}
      {local && result && <p className="text-sm text-amber-800">الناتج محلي ويعتمد على النص الموجود.</p>}
      {(result || fieldReview) && !!notices.length && <div role="status" className="rounded-xl bg-amber-50 p-3 text-sm text-amber-950">
        <strong>سياسات المحطة في المقترح</strong>
        {notices.map(rule => <p key={rule.phrase}>{policyKinds[rule.kind]} «<bdi>{rule.phrase}</bdi>» · {policyActions[rule.action]}</p>)}
      </div>}
      {stale && <p role="status" className="text-sm text-amber-800">تغير النص في المحرر. أعد التوليد لتراجعه مع أحدث نسخة.</p>}
      {fieldReview && fields && activeCommand === fieldReview.command && !scopeChanged && <>
        <p className="text-sm text-slate-700">الاعتماد يغيّر المسودة المحلية فقط. تحقّق من الوقائع واحفظ يدويًا.</p>
        {fieldReview.suggestions.map(text => <FieldResultCard key={text} command={activeCommand} text={text} previous={fieldReview.previous}
          label={fields.context === 'story' && ['/ملخص', '/مقدمة-مذيع', '/اختصار-للهواء'].includes(activeCommand) ? 'نص المذيع' : undefined}
          wpm={fields.wpm} stylebook={stylebook} disabled={!!stale || busy} canRegenerate={canGenerate && !busy}
          regenerate={() => void generate()} copy={value => void copy(value)} apply={value => {
            if (stale || revision() !== reviewRevision.current || fields.previous(activeCommand) !== fieldReview.previous) {
              clearResult();
              setError(staleEdit);
              return;
            }
            sendFeedback(value === text ? 'applied' : 'edited');
            fields.apply(activeCommand, value);
            onClose();
          }} />)}
      </>}
      {styleReport && (
        <p className={`text-xs font-semibold ${styleReport.count > 0 ? 'text-amber-800' : 'text-emerald-700'}`}>
          {styleReport.count > 0
            ? `تنبيهات الدليل الأسلوبي (${styleReport.count}): ${styleReport.violations.slice(0, 3).map(v => `${v.term}${v.replacement ? ` ← ${v.replacement}` : ''}`).join(' · ')}`
            : '✓ متوافق مع الدليل الأسلوبي المعتمد'}
        </p>
      )}
      {result?.type === 'TV_REWRITE' && !scopeChanged && <section className={resultPanel} aria-label="المسودة التلفزيونية المقترحة">
        <h3 className="font-bold">{result.title}</h3>{!scriptOnly && <p className="text-sm">{result.summary}</p>}
        <div className="rich-content text-sm break-words" dangerouslySetInnerHTML={{ __html: sanitizeHtml(result.content) }} />
        <AiEditComparison before={snapshot.current} patch={scriptOnly ? { title: result.title, content: result.content } : result} />
        {rewriteOptions.length > 0 ? <>
          <fieldset className="flex flex-wrap gap-x-4 border-t border-slate-200 pt-2" disabled={applyUnavailable}>
            <legend className="pe-2 text-sm font-bold text-slate-800">الحقول المقترحة للإدراج</legend>
            {rewriteOptions.map(({ field, label }) => <label key={field} className="inline-flex min-h-11 items-center gap-2 text-sm text-slate-800">
              <input type="checkbox" className="size-4 shrink-0 accent-blue-700" checked={chosenRewrite.includes(field)} onChange={event => {
                const checked = event.target.checked;
                setChosenRewrite(current => checked ? [...current, field] : current.filter(value => value !== field));
              }} />
              {label}
            </label>)}
          </fieldset>
          <button type="button" className={action} disabled={applyUnavailable || !chosenRewrite.length} onClick={() => {
            const patch: EditorPatch = {};
            for (const { field } of rewriteOptions) if (chosenRewrite.includes(field)) patch[field] = result[field];
            apply(patch);
          }}>إدراج الحقول المحددة</button>
        </> : <p role="status" className="text-sm text-slate-700">المقترح يطابق نص المحرر.</p>}
      </section>}
      {result?.type === 'HEADLINES' && <ul className="space-y-2">
        {result.headlines.map((headline, index) => {
          const text = headline.title.replace(/[\r\n]+/g, ' ').trim();
          const patch = scriptOnly || headlineTarget === 'title' ? { title: text }
            : headlineTarget === 'shortTitle' ? { shortTitle: text }
            : { title: text, shortTitle: text };
          const tooLongForTicker = patch.shortTitle !== undefined && text.length > 120;
          return <li key={index} className={resultPanel}>
          <h3 className="font-bold">{headline.title}</h3><p className="text-sm">{headline.type} · {headline.strap}</p>
          <AiEditComparison before={snapshot.current} patch={patch} />
          {tooLongForTicker && <p role="status">يتجاوز الاقتراح حدّ الشريط البالغ ١٢٠ حرفًا. انسخه واختصره قبل إدراجه.</p>}
          {scriptOnly && headline.title.trim() === currentTitle.trim() && <p role="status">هذا هو عنوان القصة الحالي.</p>}
          {scriptOnly && headline.title.trim().length > 200 && <p role="status">انسخ العنوان واختصره إلى ٢٠٠ حرف قبل حفظ القصة.</p>}
          <div className="flex flex-wrap gap-2">
            <button type="button" className={control} onClick={() => void copy(headline.title)}>نسخ العنوان</button>
            {scriptOnly && onAddStrap && headline.strap.trim() && <button type="button" className={control}
              disabled={applyUnavailable} onClick={() => {
                if (revision() !== reviewRevision.current || applyUnavailable) return;
                onAddStrap(headline.strap.trim());
                onClose();
              }}>إضافة الشارة للمسودة</button>}
            <button type="button" className={action} disabled={applyUnavailable || !text || tooLongForTicker ||
              (scriptOnly && (headline.title.trim() === currentTitle.trim() || headline.title.trim().length > 200))}
              onClick={() => apply(patch)}>
              {scriptOnly ? 'استخدام عنوان القصة' : headlineTarget === 'shortTitle' ? 'استخدام العنوان المختصر' : 'استخدام العنوان'}
            </button>
          </div>
        </li>})}
      </ul>}
      {result?.type === 'ANCHOR_LEAD' && <ul className="space-y-2">
        {[result.lead1, result.lead2].filter(Boolean).map((lead, index) => <li key={index} className={resultPanel}>
          <p className="text-sm">{lead}</p>
          <AiEditComparison before={snapshot.current} patch={scriptOnly ? { content: lead } : { summary: lead }} />
          <button type="button" className={action} disabled={applyUnavailable} onClick={() => {
            if (!scriptOnly) { apply({ summary: lead }); return; }
            const p = document.createElement('p');
            p.textContent = lead;
            apply({ content: p.outerHTML });
          }}>{scriptOnly ? 'استخدام كنص المذيع' : 'استخدام كملخص'}</button>
        </li>)}
      </ul>}
      {result?.type === 'LOCAL_PROOFREAD' && !stale && !scopeChanged && <section className={resultPanel} aria-label="تصحيحات التدقيق المحلي">
        <h3 className="font-bold">اختر التصحيحات التي تريد استخدامها</h3>
        <p className="text-sm text-slate-700">{scriptOnly
          ? 'تُطبّق في محرر القصة فقط. راجع نص المذيع قبل الحفظ.'
          : 'تُطبّق في محرر الخبر فقط وقد تبقى في مسودة المتصفح. لا تُحفظ على الخادم ولا تُنشر تلقائيًا.'}</p>
        {result.review.issues.length ? <>
          <fieldset className="divide-y divide-slate-200" aria-label="التصحيحات المقترحة">
            {result.review.issues.map((issue, index) => <label key={index} className="flex min-h-11 items-center gap-2 py-2 text-sm text-slate-800">
              <input type="checkbox" className="size-4 shrink-0 accent-blue-700"
                checked={chosenProof.includes(index)} onChange={event => {
                  const checked = event.target.checked;
                  setChosenProof(current => checked ? [...current, index] : current.filter(value => value !== index));
                }} />
              <span className="min-w-0 break-words">{issue.message}</span>
            </label>)}
          </fieldset>
          {result.review.more && <p className="text-sm text-slate-700">تُعرض أول 12 نتيجة. أعد التدقيق بعد مراجعتها.</p>}
          {selectedProofHtml && <AiEditComparison before={snapshot.current} patch={{ content: selectedProofHtml }} />}
          <p role="status" className="text-sm text-slate-700">التصحيحات المحددة: {chosenProof.length}</p>
          <button type="button" className={action} disabled={!selectedProofHtml || !onApplyChanges} onClick={() => {
            const current = result.review.apply(chosenProof, snapshot.current.content, revision());
            if (current !== null) apply({ content: current });
          }}>تطبيق التصحيحات المحددة</button>
        </> : <p className="text-sm text-slate-700">{result.review.quoteFormatUnclear
          ? 'لم تُعرض تصحيحات لأن تنسيق الاقتباسات غير واضح. راجع النص يدويًا.'
          : 'لم يظهر تصحيح محلي مقترح. هذا ليس تدقيقًا للأسماء أو صحة المعلومات.'}</p>}
      </section>}
      {scopeChanged && !stale && <p role="status" className="text-sm text-amber-800">{staleEdit}</p>}
      {result?.type === 'PROOFREAD' && <section className={resultPanel} aria-label="نتيجة التدقيق">
        {result.notes.length > 0 && <ul className="list-disc ps-5 text-sm">{result.notes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
        <div className="rich-content text-sm" dangerouslySetInnerHTML={{ __html: sanitizeHtml(result.polishedContent) }} />
        <AiEditComparison before={snapshot.current} patch={{ content: result.polishedContent }} />
        {amendedFacts.length > 0 && <p role="status" className="break-words rounded-lg bg-amber-50 p-2 text-sm text-amber-900">
          راجع الأرقام والاقتباسات التي تغيّرت {amendedFacts.map(item => <bdi key={item.value} className="me-2">{item.value}</bdi>)}
        </p>}
        <button type="button" className={action} disabled={applyUnavailable || !plainText(result.polishedContent)} onClick={() => apply({ content: result.polishedContent })}>
          {reviewParagraph.current ? 'تطبيق تعديل الفقرة' : 'تطبيق النص المصوب'}
        </button>
      </section>}
      {result?.type === 'PROMPTER_POLISH' && !scopeChanged && <section className={resultPanel} aria-label="نتيجة التشكيل والتلقين">
        {result.breathWarnings.length > 0 && <ul className="list-disc ps-5 text-xs text-amber-800">{result.breathWarnings.map((note, index) => <li key={index}>{note}</li>)}</ul>}
        {result.diacriticNotes.length > 0 && <ul className="list-disc ps-5 text-xs text-slate-700">{result.diacriticNotes.map((note, index) => <li key={index}>{note}</li>)}</ul>}
        <div className="rich-content text-sm" dangerouslySetInnerHTML={{ __html: sanitizeHtml(result.polishedContent) }} />
        <AiEditComparison before={snapshot.current} patch={{ content: result.polishedContent }} />
        <button type="button" className={action} disabled={applyUnavailable || !plainText(result.polishedContent)} onClick={() => apply({ content: result.polishedContent })}>
          تطبيق صياغة التلقين في المتن
        </button>
      </section>}
      {result && 'suggestions' in result && <section className="space-y-3" aria-label="المقترحات">
        <p className="text-sm text-amber-800">{result.type === 'GUESTS' ? 'تحقّق من الهوية والصفة الحالية من مصدر موثوق قبل نسخ الاقتراح أو إدراجه في دليل الضيوف.' : 'راجع كل مقترح تحريرياً قبل استخدامه.'}</p>
        {result.suggestions.length === 0 && <p className="text-sm text-slate-600">لم تُرجع الخدمة مقترحات لهذا الموجز. جرّب تحديد الموضوع أو المطلوب أكثر.</p>}
        <ul className="space-y-2">{result.suggestions.map((suggestion, index) => <li key={index} className={resultPanel}>
          <h3 className="font-bold break-words">{suggestion.title}</h3><p className="text-sm break-words">{suggestion.reason}</p>
          {result.type === 'QUESTIONS' && onReviewQuestions && <label className="flex min-h-11 items-center gap-2 text-sm font-semibold text-blue-800">
            <input type="checkbox" className="size-5 shrink-0 accent-blue-700" aria-label={'اختيار السؤال ' + suggestion.title}
              checked={selectedQuestions.includes(index)} onChange={event => {
                const checked = event.target.checked;
                setSelectedQuestions(current => checked ? [...current, index] : current.filter(item => item !== index));
              }} /> اختيار للإدراج
          </label>}
          {result.type === 'GUESTS' && <label className="flex min-h-11 items-center gap-2 text-xs text-slate-700">
            <input type="checkbox" className="size-4 accent-blue-700" checked={verifiedGuests.has(index)} onChange={event => {
              const checked = event.target.checked;
              setVerifiedGuests(current => { const next = new Set(current); if (checked) next.add(index); else next.delete(index); return next; });
            }} /> راجعت الاسم أو الصفة من مصدر موثوق
          </label>}
          <div className="flex flex-wrap gap-2">
            <button type="button" disabled={result.type === 'GUESTS' && !verifiedGuests.has(index)} className={control + ' inline-flex items-center gap-2'} onClick={() => void copy(suggestion.title)}><Copy size={16} aria-hidden="true" />نسخ المقترح</button>
            {result.type === 'QUESTIONS' && onUseQuestion && <button type="button" className={action} onClick={() => { onClose(); onUseQuestion(suggestion.title); }}>فتح مسودة سؤال</button>}
            {result.type === 'IDEAS' && onUseIdea && <button type="button" className={action} onClick={() => { onClose(); onUseIdea(suggestion.title); }}>إضافة إلى مسودة الحقل</button>}
          </div>
        </li>)}</ul>
        {result.type === 'QUESTIONS' && onReviewQuestions && result.suggestions.length > 0 &&
          <button type="button" className={action} disabled={!selectedQuestions.length} onClick={() => {
            const chosen = result.suggestions.flatMap((item, index) => selectedQuestions.includes(index) ? [item.title] : []);
            onClose();
            onReviewQuestions(chosen);
          }}>راجع الأسئلة المختارة ({selectedQuestions.length})</button>}
      </section>}
    </div>
  </NewsCopilotFrame>;
}
