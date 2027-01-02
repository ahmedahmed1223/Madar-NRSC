import { recentConversation, withPinnedCorrection } from '../../shared/conversationWindow';
import { defaultWorkspaceCapabilities } from '../../shared/aiWorkspaceLocalSettings';
import { isAssistantBlocked } from '../../shared/assistantSurfaces';
import type { AssistantMode } from './AssistantEntry';
import { useCallback, useEffect, useRef, useState } from 'react';
import { EyeOff, Globe } from 'lucide-react';
import { apiService } from '../../services/api';
import { ApiError, apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { askWorkspaceAssistant, observeWorkspaceAssistantInvalidation, workspaceAssistantFailure, type WorkspaceAnswer } from '../../services/workspaceAssistant';
import { dataStore } from '../../services/dataStore';
import { AssistantReport } from '../workspace/AssistantReport';
import { AssistantGuide, isGuideAnswer } from '../workspace/AssistantGuide';
import { localGuideRequest, screenGuideQuestion } from '../../shared/assistantGuideIntent';
import { personalReportQuestion } from '../../shared/assistantReportQuery';
import { StationFacts, StationQuestions } from '../workspace/AssistantStationChecks';
import { workspacePreferenceSuggestion } from '../../shared/aiWorkspaceMemory';
import { asksForLiveWeb, declinesWebSearch } from '../../shared/aiWebIntent';
import type { AiWorkspaceEvidenceReference, WorkspaceWebResult } from '../../shared/aiWorkspaceGeneration';
import { getAiWorkspaceAgentProfile, type AiWorkspaceAgentId } from '../../shared/aiWorkspaceAgents';
import { copyTextToClipboard } from '../../services/clipboard';
import type { AiWorkspaceProject } from '../../shared/aiWorkspaceProjects';
import { isEditingTarget, matchesShortcutKey } from '../../shared/keyboard';
import { aiWorkspaceThreadSchema, type AiWorkspaceThread } from '../../shared/aiWorkspace';
import { AiWorkspaceAgentLibrary } from './AiWorkspaceAgentLibrary';
import { AiWorkspaceMemory } from './AiWorkspaceMemory';
import { AiWorkspaceSharedMemory } from './AiWorkspaceSharedMemory';
import { AiWorkspaceProjectReferences } from './AiWorkspaceProjectReferences';
import { AiWorkspaceProjects } from './AiWorkspaceProjects';
import { AiWorkspaceTranscriptSearch } from './AiWorkspaceTranscriptSearch';
import { EvidenceSearchPanel } from '../preparation/evidence/EvidenceSearchPanel';
import type { StudioEvidenceHit, StudioEvidenceWorkspace } from '../../shared/studioEvidence';
import { AiWorkspaceDock, type AiWorkspaceArea, type AiWorkspaceMessage, type AiWorkspacePresentation } from './AiWorkspaceDock';
import { AiPointCapsule } from './AiPointCapsule';
import { useAiWorkspaceGeneration } from './useAiWorkspaceGeneration';
import { WorkspaceDisclosure, routeKey, providerName } from './WorkspaceDisclosure';
import { lazy, Suspense } from 'react';
import { TurnContext, EditorialStart } from './EditorialStart';
import './AiWorkspaceHost.css';

const ReviewDesk = lazy(() => import('../settings/aiStudioQuality/AiStudioQualityCenter')
  .then(module => ({ default: module.AiStudioQualityCenter })));

const contextualLabels: Readonly<Record<string, string>> = {
  news: 'الأخبار', 'news-editor': 'محرر الخبر', stories: 'التغطيات', wires: 'المصادر',
  bulletins: 'النشرات والرانداون', programs: 'البرامج', 'program-detail': 'البرنامج',
  episodes: 'الحلقات', 'episode-workspace': 'مساحة إعداد الحلقة', rundown: 'الرانداون',
  tasks: 'المهام والتكليفات', cards: 'بطاقات الإنتاج', 'work-log': 'سجل العمل',
  reports: 'التقارير', 'work-log-reports': 'تقارير الإنجازات', 'media-archive': 'الأرشيف',
  settings: 'الإعدادات',
};
const pageStarters: Readonly<Record<string, string>> = {
  'news-editor': 'ساعدني في مراجعة صياغة فقرة واحدة. سأضع النص الذي أريد مراجعته.',
  news: 'ساعدني في بناء زاوية تحريرية واقتراح مصادر للتحقق من الموضوع الذي سأذكره.',
  stories: 'اقترح طريقة لترتيب أحداث التغطية ورصد المعلومات التي تحتاج إلى تحقق.',
  bulletins: 'ساعدني في حساب مدة النشرة وترتيب الفقرات حسب الأولوية بعد أن أزوّدك بالقائمة.',
  programs: 'ساعدني في تطوير فكرة برنامج إلى محاور مناسبة للجمهور المستهدف.',
  'program-detail': 'اقترح زوايا للحلقة التالية ومبررات اختيار كل زاوية.',
  'episode-workspace': 'ساعدني في وضع أسئلة الضيف وخطة إعداد الحلقة حسب الملخص الذي سأكتبه.',
  tasks: 'رتّب معي خطوات تنفيذ المهمة وحدد الأسئلة التي أحتاج إلى حسمها قبل البدء.',
  cards: 'حوّل وصف التكليف الذي سأكتبه إلى خطوات قابلة للتسليم ومراجعات واضحة.',
  'work-log': 'ساعدني في تلخيص الإنجازات من النقاط التي سأزوّدك بها.',
  'work-log-reports': 'ساعدني في تفسير المؤشرات التي سأكتبها وفصل الوقائع عن التوقعات.',
  reports: 'فسّر المؤشر الذي سأحدده واقترح طريقة لمقارنته عبر الفترات.',
  'media-archive': 'اقترح كلمات مفتاحية للعثور على مواد تخص الموضوع الذي سأذكره.',
  settings: 'ساعدني في فهم طريقة عمل أحد إعدادات مدار وتأثيره على الاستخدام.',
};
const newsroomContext = new Set(['news', 'news-editor', 'stories', 'wires', 'bulletins', 'news-preparation']);
const programmeContext = new Set(['programs', 'program-detail', 'episodes', 'episode-workspace', 'rundown', 'programmes-preparation']);


interface Props {
  openRequest?: string;
  onOpenHandled?: (value: undefined) => void;
  userId: string;
  entryScope: string;
  databaseId: string;
  screen: string;
  programId?: string | null;
  episodeId?: string | null;
  activeRecord?: { kind: 'news' | 'story' | 'episode' | 'bulletin' | 'task' | 'wire' | 'handover'; id: string; title: string } | null;
  canOpenNewsroom: boolean;
  canOpenProgrammes: boolean;
  canOpenArchive?: boolean;
  canReviewEditorial?: boolean;
  onNavigate: (path: string) => void;
  canConfigureChat?: boolean;
  onUseOutput?: (text: string) => boolean;
}

interface JournalEntry {
  webResult?: WorkspaceWebResult;
  model?: string;
  provider?: string;
  instructions?: string[];
  id: string;
  input: string;
  output: string;
  state: 'pending' | 'complete' | 'interrupted';
  createdAt: number;
}

export default function AiWorkspaceHost({ openRequest, onOpenHandled, userId, entryScope, databaseId, screen, programId, episodeId, activeRecord = null, canOpenNewsroom, canOpenProgrammes, canOpenArchive = false, canReviewEditorial = false, canConfigureChat = false, onNavigate, onUseOutput }: Props) {
  const hiddenKey = 'madar-ai-workspace:hidden:' + JSON.stringify([userId, databaseId]);
  const [hidden, setHidden] = useState(() => {
    // Older builds persisted "true" on any close, even when the user did not ask to hide the launcher.
    try { return localStorage.getItem(hiddenKey) === 'manual'; }
    catch { return false; }
  });
  const [presentation, setPresentation] = useState<AiWorkspacePresentation>('quick');
  const [area, setArea] = useState<AiWorkspaceArea>('chat');
  const [knowledgeWorkspace, setKnowledgeWorkspace] = useState<StudioEvidenceWorkspace>(canOpenNewsroom ? 'newsroom' : 'programmes');
  const [thread, setThread] = useState<AiWorkspaceThread | null>(null);
  const [evidenceSelection, setEvidenceSelection] = useState<{ scope: string; items: StudioEvidenceHit[] } | null>(null);
  const [attachedTranscripts, setAttachedTranscripts] = useState<{ scope: string; items: Omit<Extract<AiWorkspaceEvidenceReference, { kind: 'transcript' }>, 'kind'>[] } | null>(null);
  const [attachActiveRecord, setAttachActiveRecord] = useState(false);
  const [useTools, setUseTools] = useState(false);
  const [quickCheckResult, setQuickCheckResult] = useState<{ label: string; answer: WorkspaceAnswer } | null>(null);
  const [localError, setLocalError] = useState('');
  const [quickCheckBusy, setQuickCheckBusy] = useState(false);
  const staticGuide = useRef(false);
  const quickCheckAbort = useRef<AbortController | null>(null);
  const [bridgePrompt, setBridgePrompt] = useState<{ id: string; text: string } | null>(null);
  const [project, setProject] = useState<AiWorkspaceProject | null>(null);
  const [referenceProjectId, setReferenceProjectId] = useState<string | null>(null);
  const [projectOpen, setProjectOpen] = useState(false);
  const [projectThread, setProjectThread] = useState<AiWorkspaceThread | null>(null);
  const projectDirty = useRef(false);
  const [history, setHistory] = useState<{ threadId: string; messages: AiWorkspaceMessage[] } | null>(null);
  const [historyError, setHistoryError] = useState<{ threadId: string; message: string } | null>(null);
  const [retry, setRetry] = useState(0);
  const [forking, setForking] = useState(false);
  const pendingFork = useRef<{ threadId: string; turnId: string; requestId: string } | null>(null);
  const forkInFlight = useRef(false);
  const [chatMode, setChatMode] = useState<AssistantMode>('editorial');
  const [optionsOpen, setOptionsOpen] = useState(false);
  const freeMode = chatMode === 'free' && !projectOpen;
  const proactive = chatMode === 'proactive' && !projectOpen;
  const [temporary, setTemporary] = useState(false);
  const [memoryOptions, setMemoryOptions] = useState<{ scope: string; personal: boolean; shared: boolean }>();
  const [projectMemoryChoice, setProjectMemoryChoice] = useState<string | null>(null);
  const [preferenceProposal, setPreferenceProposal] = useState<{
    scope: string; note: NonNullable<ReturnType<typeof workspacePreferenceSuggestion>>; reviewing: boolean;
  } | null>(null);
  const [agentId, setAgentId] = useState<AiWorkspaceAgentId | null>(null);
  const modelKey = 'madar-ai-workspace:model:' + JSON.stringify([userId, databaseId]);
  const [preferredModel, setPreferredModel] = useState(() => {
    try { return localStorage.getItem(modelKey) ?? ''; }
    catch { return ''; }
  });
  const screenBlocked = isAssistantBlocked(screen);
  const conversationOpen = !hidden && !screenBlocked && presentation !== 'quick' && (projectOpen || area === 'chat');
  const threadId = projectOpen ? projectThread?.id : thread?.id;
  const projectId = projectOpen ? project?.id : undefined;
  const isTemporary = temporary && !projectOpen;
  const projectMemoryScope = projectId && projectThread ? JSON.stringify([userId, databaseId, entryScope, projectId, projectThread.id]) : null;

  const preferenceScope = !projectOpen && !isTemporary && threadId
    ? JSON.stringify([userId, databaseId, entryScope, threadId]) : null;
  const activeProposal = preferenceScope && preferenceProposal?.scope === preferenceScope ? preferenceProposal : null;
  useEffect(() => { setProjectMemoryChoice(null); }, [projectMemoryScope]);
  useEffect(() => { setPreferenceProposal(null); }, [preferenceScope]);
  const canReadHistory = threadId !== undefined && conversationOpen && !isTemporary;
  const refreshHistory = useCallback(() => setRetry(value => value + 1), []);
  const generation = useAiWorkspaceGeneration({ threadId, projectId, temporary: isTemporary, open: conversationOpen, onArchiveRefresh: refreshHistory });
  const { enabled, allowedModels, defaultModel, allowedAgentIds = [] } = generation.availability;
  const capabilities = generation.availability.capabilities ?? defaultWorkspaceCapabilities;
  const temporaryAllowed = capabilities.temporaryChat !== false;
  const allowRegeneration = capabilities.regeneration !== false;
  const allowBranching = capabilities.branching !== false;
  const formattedAnswers = capabilities.formattedAnswers !== false;
  useEffect(() => {
    if (temporary && !temporaryAllowed) {
      generation.resetTemporary();
      setTemporary(false);
      notify({ type: 'warning', message: 'أوقفت الإدارة المحادثة المؤقتة. أُغلقت الجلسة دون حفظ محتواها.' });
    }
  }, [temporary, temporaryAllowed, generation.resetTemporary]);
  const useProjectMemory = capabilities.projectMemory && projectMemoryScope !== null && projectMemoryChoice === projectMemoryScope;
  const selectedAgent = capabilities.agents && !freeMode && !projectOpen && !isTemporary && agentId && allowedAgentIds.includes(agentId) ? getAiWorkspaceAgentProfile(agentId) : undefined;
  const remoteRoutes = generation.availability.remoteRoutes ?? [];
  const remote = remoteRoutes.find(route => routeKey(route) === preferredModel)
    ?? (allowedModels.length ? undefined : remoteRoutes[0]);
  const model = remote?.model ?? (allowedModels.includes(preferredModel) ? preferredModel : defaultModel ?? allowedModels[0] ?? '');
  const modelHint = generation.modelStatus === 'loading' ? 'جارٍ التحقق من نماذج المحادثة…' : <>
    <span>{generation.modelStatus === 'error' ? 'تعذّر التحقق من نماذج المحادثة. تحقق من الاتصال.'
      : canConfigureChat ? 'لا يوجد نموذج محادثة متاح. للمحادثة إعداد مستقل عن التحرير.'
      : 'لا يوجد نموذج محادثة متاح لحسابك. راجع مسؤول النظام.'}</span>
    <span className="aiw-model-actions">
      {canConfigureChat && generation.modelStatus === 'ready' && <button type="button" onClick={() => {
        onNavigate('/settings/ai');
        setPresentation('quick');
      }}>إعداد نماذج المحادثة</button>}
      <button type="button" onClick={generation.retryModels}>إعادة الفحص</button>
    </span>
  </>;
  const domain = freeMode ? undefined : canOpenProgrammes && (projectOpen ? !!(project?.programId || project?.episodeId) : programmeContext.has(screen))
    ? 'programmes' as const : !projectOpen && canOpenNewsroom && newsroomContext.has(screen) ? 'news' as const : undefined;
  const contextKey = JSON.stringify([threadId, projectId, isTemporary, remote?.provider, model, domain, selectedAgent?.id, freeMode, capabilities, activeRecord ? `${activeRecord.kind}:${activeRecord.id}` : '']);
  const memoryScope = JSON.stringify([entryScope, threadId, projectId, isTemporary, domain, freeMode]);
  const useMemory = capabilities.personalMemory && !freeMode && !isTemporary && memoryOptions?.scope === memoryScope && memoryOptions.personal;
  const useSharedMemory = capabilities.sharedMemory && !freeMode && !isTemporary && memoryOptions?.scope === memoryScope && memoryOptions.shared;
  useEffect(() => { setMemoryOptions(undefined); }, [memoryScope]);
  useEffect(() => {
    quickCheckAbort.current?.abort();
    setAttachActiveRecord(false);
    setQuickCheckResult(null);
    setLocalError('');
  }, [activeRecord?.kind, activeRecord?.id, userId, databaseId, freeMode, isTemporary, projectOpen, capabilities.evidence, thread?.id, projectThread?.id, presentation, screen]);
  useEffect(() => {
    const clear = () => {
      quickCheckAbort.current?.abort();
      setQuickCheckResult(null);
      setLocalError('');
    };
    const stop = observeWorkspaceAssistantInvalidation(listener => dataStore.subscribe(listener), clear, () => staticGuide.current);
    window.addEventListener('offline', clear);
    window.addEventListener('madar:workspace-assistant-changed', clear);
    return () => { stop(); window.removeEventListener('offline', clear); window.removeEventListener('madar:workspace-assistant-changed',clear); };
  }, []);
  useEffect(() => { setUseTools(false); }, [freeMode, isTemporary, projectOpen, capabilities.agents, capabilities.evidence]);
  const [consent, setConsent] = useState<{ key: string; history: boolean; instructions: boolean } | null>(null);
  const canInclude = !!remote && generation.availability.remoteContext;
  const historyAllowed = capabilities.history && !!remote && !!(canInclude || generation.availability.remoteHistory);
  // This is a preference for what to preview, never a reusable approval to send.
  const [followChoice, setFollowChoice] = useState<{ key: string; active: boolean } | null>(null);
  const followKey = historyAllowed && conversationOpen && (threadId || isTemporary)
    ? JSON.stringify([userId, entryScope, threadId, projectId, isTemporary, remote.provider, model, !!canInclude]) : null;
  // Restoring a preference is not approval to disclose the next set of messages.
  const followPreference = 'madar-ai-workspace:context-off:' + JSON.stringify([databaseId, userId, projectId, threadId]);
  const following = followKey !== null && (followChoice?.key === followKey ? followChoice.active : !isTemporary && (() => {
    try { return localStorage.getItem(followPreference) !== '1'; } catch { return true; }
  })());
  useEffect(() => { setFollowChoice(null); }, [followKey]);
  // Leaving and returning to a model or conversation must not revive an old choice.
  useEffect(() => { setConsent(null); }, [contextKey, canInclude, conversationOpen, historyAllowed]);
  const includeHistory = historyAllowed && (following || (consent?.key === contextKey && consent.history));
  const includeInstructions = canInclude && consent?.key === contextKey && consent.instructions && !isTemporary;
  const [skipWebFor, setSkipWebFor] = useState<string | null>(null);
  const webScope = JSON.stringify([userId, entryScope, projectId, isTemporary ? 'temporary' : threadId]);
  const modelHasWeb = remote?.provider === 'openai' && remote.webSearch === true;
  const webAvailable = (isTemporary || !!threadId) && modelHasWeb;
  const seenWarnings = useRef(new Set<string>());
  useEffect(() => {
    if (!canConfigureChat || !conversationOpen || !remote?.webSearchUnavailable) return;
    const id = 'madar-ai-workspace:admin-hint:' + JSON.stringify([databaseId, userId, remote.provider, remote.model, remote.webSearchUnavailable]);
    if (seenWarnings.current.has(id)) return;
    seenWarnings.current.add(id);
    try {
      if (localStorage.getItem(id)) return;
      localStorage.setItem(id, '1');
    } catch { /* In-memory deduplication remains available. */ }
    notify({ type: 'warning', message: 'يتعذّر بحث الويب لهذا النموذج. راجع نماذج المحادثة في إعدادات الذكاء الاصطناعي.' });
  }, [canConfigureChat, conversationOpen, databaseId, userId, remote]);
  const webSearch = webAvailable && skipWebFor !== webScope && (!includeHistory || following) && !includeInstructions;

  const changeHidden = useCallback((next: boolean) => {
    setHidden(next);
    try {
      if (next) localStorage.setItem(hiddenKey, 'manual');
      else localStorage.removeItem(hiddenKey);
    }
    catch { /* Presentation preferences are optional. */ }
  }, [hiddenKey]);

  useEffect(() => {
    if (!canReadHistory || !threadId) return;
    const controller = new AbortController();
    setHistoryError(null);
    const query = projectId ? '?' + new URLSearchParams({ project: projectId }) : '';
    void apiFetch<{ data: JournalEntry[] }>('/api/v1/ai-workspace/threads/' + encodeURIComponent(threadId) + '/turns' + query, { signal: controller.signal })
      .then(({ data }) => {
        if (controller.signal.aborted) return;
        const messages = data.flatMap(({ id, input, output, createdAt, model, provider, instructions, state, webResult }) => {
          const timestamp = new Date(createdAt).toISOString();
          return [
            { id: id + '-input', role: 'user' as const, text: input, createdAt: timestamp },
            ...(output ? [{ id: id + '-output', role: 'assistant' as const, text: output, model: model && [provider, model].filter(Boolean).join(' · '),
              instructions, webResult, streaming: state === 'pending', interrupted: state === 'interrupted', createdAt: timestamp }] : []),
          ];
        });
        setHistory({ threadId, messages });
      })
      .catch(() => {
        if (!controller.signal.aborted) setHistoryError({ threadId, message: 'تعذّر تحميل رسائل المحادثة.' });
      });
    return () => controller.abort();
  }, [canReadHistory, threadId, projectId, retry]);

  useEffect(() => {
    if (!projectId || !conversationOpen) return;
    const controller = new AbortController();
    const validate = () => {
      if (document.visibilityState === 'hidden') return;
      void apiFetch('/api/v1/ai-workspace/projects/' + encodeURIComponent(projectId), { signal: controller.signal })
        .catch(error => {
          if (controller.signal.aborted || !(error instanceof ApiError) || ![401, 403, 404].includes(error.status)) return;
          setProjectOpen(false);
          setProject(null);
          setProjectThread(null);
          setHistory(null);
          projectDirty.current = false;
          setArea('projects');
          notify({ type: 'warning', message: 'لم تعد محادثات المشروع متاحة لحسابك.' });
        });
    };
    validate();
    const timer = window.setInterval(validate, 30_000);
    window.addEventListener('focus', validate);
    return () => {
      controller.abort();
      window.clearInterval(timer);
      window.removeEventListener('focus', validate);
    };
  }, [projectId, conversationOpen]);

  const selectMode = useCallback((mode: AssistantMode) => {
    setChatMode(mode);
    setEvidenceSelection(null);
    setAttachedTranscripts(null);
    setAttachActiveRecord(false);
    setUseTools(false);
    setAgentId(null);
    setMemoryOptions(undefined);
    setConsent(null);
    setOptionsOpen(false);
  }, []);

  useEffect(() => {
    if (!openRequest) return;
    onOpenHandled?.(undefined);
    if (screenBlocked) return;
    changeHidden(false);
    if (openRequest === 'free' || openRequest === 'proactive') {
      if (generation.sending) {
        notify({ type: 'warning', message: 'انتظر اكتمال الرد أو أوقفه قبل تغيير وضع المحادثة.' });
        setPresentation('panel');
        return;
      }
      setProjectOpen(false);
      setArea('chat');
      selectMode(openRequest);
      setPresentation('panel');
      return;
    }
    setPresentation('full');
  }, [openRequest, onOpenHandled, screenBlocked, changeHidden, selectMode, generation.sending]);

  useEffect(() => {
    const onBridge = (event: Event) => {
      const detail = (event as CustomEvent<{ text?: unknown }>).detail;
      const text = typeof detail?.text === 'string' ? detail.text.trim() : '';
      if (!text || screenBlocked) return;
      changeHidden(false);
      setPresentation('panel');
      setProjectOpen(false);
      setArea('chat');
      setBridgePrompt({ id: crypto.randomUUID(), text: text.slice(0, 6000) });
    };
    window.addEventListener('madar:open-unified-assistant', onBridge);
    return () => {
      window.removeEventListener('madar:open-unified-assistant', onBridge);
      quickCheckAbort.current?.abort();
    };
  }, [screenBlocked, changeHidden]);

  useEffect(() => {
    if (screenBlocked) return;
    const toggle = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.repeat || isEditingTarget(event.target)) return;
      if (!event.altKey || !event.shiftKey || event.ctrlKey || event.metaKey || !matchesShortcutKey(event, 'a')) return;
      event.preventDefault();
      changeHidden(false);
      setPresentation(value => value === 'quick' || hidden ? 'panel' : 'quick');
    };
    window.addEventListener('keydown', toggle);
    return () => window.removeEventListener('keydown', toggle);
  }, [changeHidden, hidden, screenBlocked]);

  const availableAreas: AiWorkspaceArea[] = ['chat'];
  if (canOpenNewsroom) availableAreas.push('newsroom');
  if (canOpenProgrammes) availableAreas.push('programmes');
  if (canReviewEditorial) availableAreas.push('reviews');
  availableAreas.push('projects');
  if (canOpenNewsroom || canOpenProgrammes || canOpenArchive) availableAreas.push('knowledge');
  availableAreas.push('memory');
  if (allowedAgentIds.length && !isTemporary) availableAreas.push('agents');
  const activeArea = availableAreas.includes(area) ? area : 'chat';
  const evidenceWorkspace = knowledgeWorkspace === 'newsroom' && canOpenNewsroom || knowledgeWorkspace === 'programmes' && canOpenProgrammes
    ? knowledgeWorkspace : canOpenNewsroom ? 'newsroom' : 'programmes';

  const changeArea = (next: AiWorkspaceArea) => {
    setOptionsOpen(false);
    if (next === 'newsroom' && canOpenNewsroom) {
      onNavigate('/news-preparation');
      setPresentation('quick');
    } else if (next === 'programmes' && canOpenProgrammes) {
      onNavigate('/programmes-preparation');
      setPresentation('quick');
    } else {
      setArea(next);
    }
  };

  const openProjectConversations = async (next: AiWorkspaceProject) => {
    if (project?.id !== next.id && projectDirty.current) {
      const discard = await confirmDialog({
        message: 'لديك مسودة غير محفوظة في محادثات المشروع السابق. افتح المشروع السابق لحفظها أو تجاهل التعديلات للمتابعة.',
        title: 'الانتقال إلى مشروع آخر', confirmLabel: 'تجاهل وانتقل', focusCancel: true, danger: true,
      });
      if (!discard) return;
    }
    if (project?.id !== next.id) {
      setProjectThread(null);
      setHistory(null);
      projectDirty.current = false;
    }
    setOptionsOpen(false);
    setProject(next);
    setProjectOpen(true);
  };

  const useOutput = onUseOutput ? (text: string) => {
    if (onUseOutput(text)) setPresentation('quick');
  } : undefined;

  const closeAssistant = () => {
    setOptionsOpen(false);
    setPresentation('quick');
  };
  const hideLauncher = () => {
    closeAssistant();
    changeHidden(true);
    document.getElementById('app-main')?.focus({ preventScroll: true });
    notify({ type: 'info', message: 'أُخفي زر المساعد. اختر «مساعد مدار» من القائمة الرئيسية لإظهاره من جديد.' });
  };

  const evidenceScope = JSON.stringify([memoryScope, evidenceWorkspace]);
  const correctDesk = !domain || (domain === 'news' ? 'newsroom' : 'programmes') === evidenceWorkspace;
  const evidence = capabilities.evidence && !freeMode && thread && !isTemporary && !projectOpen && correctDesk && evidenceSelection?.scope === evidenceScope ? evidenceSelection.items : [];
  const transcriptItems = capabilities.evidence && !freeMode && thread && !isTemporary && !projectOpen && correctDesk && attachedTranscripts?.scope === evidenceScope ? attachedTranscripts.items : [];
  const evidenceCount = evidence.length + transcriptItems.length;
  const exceedsLimit = (count: number) => {
    if (count <= 6) return false;
    notify({ type: 'warning', message: 'الحد ستة أدلة بما فيها مقاطع التفريغ. أزل دليلًا قبل إضافة آخر.' });
    return true;
  };
  useEffect(() => { setEvidenceSelection(null); setAttachedTranscripts(null); }, [evidenceScope]);
  const effectiveActiveRecord = attachActiveRecord && activeRecord && capabilities.evidence && !freeMode && !isTemporary && !projectOpen
    ? { kind: activeRecord.kind, id: activeRecord.id } : undefined;
  const effectiveUseTools = useTools && capabilities.agents && capabilities.evidence && !freeMode && !isTemporary && !projectOpen;

  const runQuickCheck = async (label: string, question: string, ctx: { bulletinId?: string; handoverId?: string; newsId?: string; taskId?: string; episodeId?: string } = {}) => {
    quickCheckAbort.current?.abort();
    const controller = new AbortController();
    staticGuide.current = localGuideRequest(question);
    quickCheckAbort.current = controller;
    setQuickCheckResult(null);
    setLocalError('');
    setQuickCheckBusy(true);
    try {
      const answer = await askWorkspaceAssistant(question, localGuideRequest(question) ? {screen} : ctx, controller.signal);
      if (controller.signal.aborted) return false;
      if (answer.kind === 'unsupported') {
        notify({ type: 'warning', message: 'لم أفهم نطاق التقرير. جرّب «كم أنجزت هذا الأسبوع؟» أو «عدد النشرات هذا الشهر». لم يُرسل السؤال إلى النموذج.' });
        return false;
      }
      staticGuide.current = isGuideAnswer(answer);
      setQuickCheckResult({ label, answer });
      return true;
    } catch (error) {
      const failure = workspaceAssistantFailure(error);
      if (!controller.signal.aborted) setLocalError(failure === 'forbidden'
        ? 'المصدر أو النطاق غير متاح لحسابك.' : failure === 'disabled'
          ? 'مساعد مساحة العمل متوقف. راجع مسؤول النظام أو افتح دليل المستخدم.' : 'تعذّر الوصول إلى المصدر. تحقّق من الاتصال ثم حاول مجددًا.');
      return false;
    } finally {
      if (quickCheckAbort.current === controller) {
        quickCheckAbort.current = null;
        setQuickCheckBusy(false);
      }
    }
  };

  const runReport = (question: string) => runQuickCheck(question.trim(), question);
  const revealReport = useCallback((node: HTMLDivElement | null) => { node?.scrollIntoView({block: 'nearest'}); }, []);
  const openSource = (path: string) => { onNavigate(path); setPresentation('quick'); };
  const localAnswer = quickCheckResult && (quickCheckResult.answer.kind === 'assistant-report' || isGuideAnswer(quickCheckResult.answer))
    ? quickCheckResult.answer : null;
  const reportNode = quickCheckBusy ? <div role="status" ref={revealReport}>جارٍ التحقق من المصدر…</div> :
    localError ? <div role="alert" ref={revealReport} className="aiw-message aiw-message-assistant">
      <button className="float-end size-9" type="button" aria-label="إغلاق التنبيه" onClick={()=>setLocalError('')}>×</button>
      <p>{localError}</p>
      <button type="button" className="min-h-10 font-semibold underline" onClick={()=>openSource('/guide')}>دليل المستخدم</button>
    </div> :
    localAnswer && quickCheckResult && <>
      <article className="aiw-message aiw-message-user" aria-label="سؤالك">{quickCheckResult.label}</article>
      <div role="status" aria-label="إجابة مدار" className="aiw-message aiw-message-assistant"
      ref={revealReport}>
      <button type="button" className="float-end min-h-8 px-2" aria-label="إغلاق الإجابة" onClick={() => setQuickCheckResult(null)}>×</button>
      <p className="text-xs font-semibold text-slate-600">{isGuideAnswer(localAnswer)?'من دليل مدار':'من بيانات مدار'}</p>
      {isGuideAnswer(localAnswer) ? <AssistantGuide answer={localAnswer} onNavigate={openSource} /> :
        <AssistantReport answer={localAnswer} onNavigate={openSource} />}
    </div></>;
  const quickChecksNode = <div className="mb-1.5 space-y-1.5 text-xs">
    <div className="flex flex-wrap items-center gap-1.5">
      {activeRecord && !isTemporary && capabilities.evidence && (
        <button
          type="button"
          aria-pressed={attachActiveRecord}
          disabled={generation.sending}
          onClick={() => {
            const next = !attachActiveRecord;
            setAttachActiveRecord(next);
            if (next && remote && canInclude && !includeInstructions) {
              setConsent({ key: contextKey, history: !!includeHistory, instructions: true });
            }
          }}
          className={`min-h-8 rounded-lg border px-2 font-semibold ${attachActiveRecord ? 'border-blue-600 bg-blue-50 text-blue-900' : 'border-slate-300 bg-white text-slate-700'}`}
        >
          {attachActiveRecord ? '✓ ' : '+ '}إرفاق السجل المفتوح
        </button>
      )}
      <button type="button" disabled={quickCheckBusy} className="min-h-8 rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50"
        onClick={() => void runQuickCheck('مهامي اليوم', 'مهامي اليوم')}>
        مهامي اليوم
      </button>
      <button type="button" disabled={quickCheckBusy} className="min-h-8 rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50"
        onClick={() => void runReport(personalReportQuestion)}>{personalReportQuestion}</button>
      <button type="button" disabled={quickCheckBusy} className="min-h-8 rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50"
        onClick={() => void runReport(screenGuideQuestion)}>{screenGuideQuestion}</button>
      <button type="button" disabled={quickCheckBusy} className="min-h-8 rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50"
        onClick={() => void runReport('كيف أضيف إنجاز؟')}>كيف أضيف إنجاز؟</button>
      {activeRecord?.kind === 'bulletin' && (
        <button type="button" disabled={quickCheckBusy} className="min-h-8 rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50"
          onClick={() => void runQuickCheck('جاهزية النشرة', 'ما الذي ينقص هذه النشرة؟', { bulletinId: activeRecord.id })}>
          فحص جاهزية النشرة
        </button>
      )}
      {activeRecord?.kind === 'handover' && (
        <button type="button" disabled={quickCheckBusy} className="min-h-8 rounded-lg border border-slate-300 bg-white px-2 font-semibold text-slate-700 hover:bg-slate-50"
          onClick={() => void runQuickCheck('ملخص التسليم', 'لخّص تسليم الوردية', { handoverId: activeRecord.id })}>
          ملخص التسليم
        </button>
      )}
    </div>
    {capabilities.evidence && <details>
      <summary className="cursor-pointer py-1 font-semibold">اسأل أرشيف الأخبار واستعلم عن المحطة</summary>
      <StationQuestions busy={quickCheckBusy} ask={question => void runQuickCheck(question, question)} />
    </details>}
    {quickCheckResult && !localAnswer && <div role="status" className="rounded-lg border border-slate-200 bg-slate-50 p-2 text-slate-800">
      <div className="flex items-center justify-between gap-2 font-semibold">
        <span>{quickCheckResult.label}</span>
        <button type="button" className="text-slate-500 hover:text-slate-800" aria-label="إغلاق الفحص السريع" onClick={() => setQuickCheckResult(null)}>×</button>
      </div>
      <StationFacts answer={quickCheckResult.answer} onNavigate={path => { onNavigate(path); setPresentation('quick'); }} />
      {quickCheckResult.answer.kind === 'my-tasks-today' && (
        quickCheckResult.answer.tasks.length ? <ul className="mt-1 space-y-1">
          {quickCheckResult.answer.tasks.slice(0, 5).map(t => <li key={t.id}>
            <button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => { onNavigate(t.path); setPresentation('quick'); }}>{t.title}</button>
            <span className="text-slate-600"> · {t.when === 'overdue' ? 'متأخرة' : 'اليوم'}</span>
          </li>)}
        </ul> : <p className="mt-1 text-slate-600">لا توجد مهام مستحقة اليوم أو متأخرة.</p>
      )}
      {quickCheckResult.answer.kind === 'bulletin-readiness' && (
        <div className="mt-1 space-y-1">
          <p>{quickCheckResult.answer.issues.length ? `ملاحظات (${quickCheckResult.answer.issues.length}): ${quickCheckResult.answer.issues.slice(0, 3).map(i => i.message).join(' · ')}` : 'لم تظهر نواقص في الفقرات المتاحة.'}</p>
          <button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => { onNavigate(quickCheckResult.answer.kind === 'bulletin-readiness' ? quickCheckResult.answer.source.path : '/bulletins'); setPresentation('quick'); }}>
            فتح النشرة
          </button>
        </div>
      )}
      {quickCheckResult.answer.kind === 'handover-summary' && (
        <div className="mt-1 space-y-1">
          <p className="font-semibold">{quickCheckResult.answer.source.title}</p>
          {quickCheckResult.answer.source.note && <p className="line-clamp-3 text-slate-700">{quickCheckResult.answer.source.note}</p>}
          <button type="button" className="font-semibold text-blue-700 hover:underline" onClick={() => { onNavigate(quickCheckResult.answer.kind === 'handover-summary' ? quickCheckResult.answer.source.path : '/roster'); setPresentation('quick'); }}>
            فتح التسليم
          </button>
        </div>
      )}
      {!['my-tasks-today', 'bulletin-readiness', 'handover-summary', 'system-readiness', 'previous-guests',
        'archive-quotes', 'bulletin-shortfalls', 'station-overdue'].includes(quickCheckResult.answer.kind) && (
        <p className="mt-1 text-slate-600">لا تتوفر بيانات مطابقة في السجل المحدد.</p>
      )}
    </div>}
  </div>;

  const pinScope = JSON.stringify([databaseId, userId, memoryScope, contextKey, remote && routeKey(remote), capabilities.history]);
  const [pin, setPin] = useState({ scope: '', text: '' });
  const [previewScope, setPreviewScope] = useState('');
  const pinned = pin.scope === pinScope ? pin.text : '';
  const setPinned = (text: string) => setPin({ scope: pinScope, text });
  useEffect(() => setPin({ scope: '', text: '' }), [pinScope]);
  const canPin = !!threadId && !isTemporary && capabilities.history && (!remote || includeHistory);
  const send = async (text: string, regenerateFrom?: string, searchOnly = false) => {
    if ((isTemporary && !temporaryAllowed) || (regenerateFrom && !allowRegeneration)) return false;
    const docRefs = evidence.flatMap((item): AiWorkspaceEvidenceReference[] =>
      item.kind === 'news' && item.publishedExcerpt
        ? [{ kind: 'news', id: item.id, version: item.version }]
        : item.kind === 'wire' && item.canAttach !== false
          ? [{ kind: 'wire', id: item.id, version: item.version }]
          : []
    );
    const transcriptRefs: AiWorkspaceEvidenceReference[] = transcriptItems.map(item => ({ kind: 'transcript' as const, ...item }));
    if (exceedsLimit(docRefs.length + transcriptRefs.length)) return false;
    const references: AiWorkspaceEvidenceReference[] = [...docRefs, ...transcriptRefs];
    const hasAttachments = !!(references.length || selectedAgent || effectiveActiveRecord || effectiveUseTools);
    // A web turn has its own review. Never merge a project, attachment or previous
    // turn into the search. Following resumes unchanged after this one question.
    if (searchOnly || (webSearch && !regenerateFrom && !hasAttachments && asksForLiveWeb(text))) {
      if (!webAvailable || regenerateFrom) return false;
      const sent = await generation.send(text, model, false, {
        remote, webSearch: true, requireWebSearch: true, includeHistory: false, includeInstructions: false,
      });
      if (sent) setSkipWebFor(scope => scope === webScope ? null : scope);
      return sent;
    }
    const screenDomain = capabilities.editorialInstructions ? domain : undefined;
    const editorialDomain = selectedAgent && screenDomain && !selectedAgent.domains.includes(screenDomain) ? undefined : screenDomain;
    if (remote && !includeInstructions && hasAttachments) {
      setOptionsOpen(true);
      notify({ type: 'warning', message: 'للاستعانة بالمصادر أو الوكيل أو السجل اختر السياق بعد المراجعة أو استخدم النموذج المحلي.' });
      return false;
    }
    // The disclosure flags below belong to this review only, even on cancellation or failure.
    if (remote) setConsent(null);
    const prompt = withPinnedCorrection(text, pinned, historyPreview, canPin && !regenerateFrom && !searchOnly);
    if (prompt.length > 12000) {
      notify({ type: 'warning', message: 'اختصر النص أو التصحيح المرجعي قبل الإرسال.' });
      return false;
    }
    const sent = await generation.send(prompt, model, useMemory, {
      regenerateFrom, remote, includeHistory, includeInstructions,
      webSearch: freeMode && webSearch && !includeHistory && !regenerateFrom && !declinesWebSearch(text),
      useSharedMemory, useProjectMemory: projectOpen && !isTemporary && useProjectMemory,
      evidence: references, editorialDomain, agent: selectedAgent?.id,
      activeRecord: effectiveActiveRecord, useTools: effectiveUseTools,
    });
    if (sent && !regenerateFrom) setSkipWebFor(scope => scope === webScope ? null : scope);
    if (sent && references.length) {
      setEvidenceSelection(null);
      setAttachedTranscripts(null);
    }
    if (sent && capabilities.personalMemory && !freeMode && !regenerateFrom && preferenceScope) {
      const note = workspacePreferenceSuggestion(text);
      if (note) setPreferenceProposal({ scope: preferenceScope, note, reviewing: false });
    }
    return sent;
  };

  const forkMessage = async (message: AiWorkspaceMessage) => {
    if (!allowBranching || !threadId || isTemporary || forkInFlight.current || generation.sending) return null;
    const turnId = message.id.replace(/-input$/, '');
    if (!/^ai-turn-[a-f0-9]{64}$/.test(turnId)) return null;
    const previous = pendingFork.current;
    const requestId = previous?.threadId === threadId && previous.turnId === turnId ? previous.requestId : crypto.randomUUID();
    pendingFork.current = { threadId, turnId, requestId };
    forkInFlight.current = true;
    setForking(true);
    try {
      const query = projectId ? '?' + new URLSearchParams({ project: projectId }) : '';
      const response = await apiFetch<{ data: unknown }>('/api/v1/ai-workspace/threads/' + encodeURIComponent(threadId) + '/fork' + query,
        { method: 'POST', json: { requestId, turnId } });
      const fork = aiWorkspaceThreadSchema.parse(response.data);
      pendingFork.current = null;
      return fork;
    } catch (error) {
      notify({ type: 'error', message: error instanceof ApiError ? error.message : 'تعذّر فتح تفرّع للمحادثة.' });
      return null;
    } finally {
      forkInFlight.current = false;
      setForking(false);
    }
  };

  const storedMessages = history?.threadId === threadId ? history?.messages ?? [] : [];
  const baseMessages = isTemporary ? generation.temporaryMessages : storedMessages;
  const messages = [...baseMessages, ...generation.messages.filter(message => !baseMessages.some(existing => existing.id === message.id))];
  const historyPreview = !canPin ? [] : recentConversation(messages.flatMap((item, index) => {
    const reply = messages[index + 1];
    return item.role === 'user' && reply?.role === 'assistant' && !reply.streaming && !reply.interrupted &&
      reply.id === item.id.replace(/-input$/, '-output') ? [{ state: 'complete', input: item.text, output: reply.text }] : [];
  }));
  const hideLauncherButton = <button type="button" className="inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-blue-800" onClick={hideLauncher}>
    <EyeOff size={16} aria-hidden="true" />إخفاء زر المساعد العائم
  </button>;
  const composerOptions = enabled ? <>
    <AiPointCapsule points={generation.availability.points} />
    {optionsOpen && <fieldset className="aiw-generation-options">
    <label>
      <span>{remoteRoutes.length ? 'المزوّد والنموذج' : 'النموذج المحلي'}</span>
      <select value={remote ? routeKey(remote) : model} disabled={generation.sending} onChange={event => {
        const value = event.target.value;
        setPreferredModel(value);
        try { localStorage.setItem(modelKey, value); } catch { /* Device storage is optional. */ }
      }}>
        {allowedModels.map(name => <option key={name} value={name}>محلي · {name}</option>)}
        {remoteRoutes.map(route => <option key={routeKey(route)} value={routeKey(route)}>{providerName[route.provider]} · {route.model}</option>)}
      </select>
    </label>
    {remote?.webSearchUnavailable && <small className="basis-full text-slate-700">
      البحث غير متاح لهذا النموذج. يمكنك مواصلة المحادثة.
      {canConfigureChat && <button type="button" className="ms-2 underline" onClick={() => {
        onNavigate('/settings/ai'); setPresentation('quick');
      }}>إعدادات البحث</button>}
    </small>}
    {!projectOpen && temporaryAllowed && <label className="aiw-option-check">
      <input type="checkbox" checked={isTemporary} disabled={generation.sending} onChange={event => {
        generation.resetTemporary();
        setTemporary(event.target.checked);
      }} />
      محادثة مؤقتة
    </label>}
    {remote && <div className="aiw-remote-context">
      {!isTemporary && generation.sessionApproval ? <button type="button" disabled={generation.sending}
        className="min-h-11 text-sm font-semibold underline" onClick={generation.forgetSession}>إلغاء موافقة الجلسة</button>
        : <span>يُراجع الإرسال الخارجي قبل المتابعة.</span>}
      {historyAllowed && !following && <label className="aiw-option-check"><input type="checkbox" disabled={generation.sending}
        checked={!!includeHistory} onChange={event => setConsent({ key: contextKey, history: event.target.checked, instructions: !!includeInstructions })} />
        إرفاق آخر الرسائل لهذه المحاولة</label>}
      {following && <small>تُرفق آخر رسائل هذه المحادثة. يستخدم بحث الويب سؤالك الحالي فقط.</small>}
      {canInclude && !isTemporary && !freeMode && <label className="aiw-option-check"><input type="checkbox" disabled={generation.sending}
        checked={!!includeInstructions} onChange={event => setConsent({ key: contextKey, history: !!includeHistory, instructions: event.target.checked })} />
        السياق المسموح والمصادر المختارة</label>}
    </div>}
    {canPin && <details className="text-xs" key={pinScope} open={previewScope === pinScope}
      onToggle={e => setPreviewScope(e.currentTarget.open ? pinScope : '')}>
      <summary className="min-h-11 cursor-pointer py-3">معاينة سجل السياق · {historyPreview.length / 2} من آخر 8 جولات</summary>
      <p>الأحدث أولى ضمن 8000 حرف. البحث على الويب يستخدم السؤال وحده. تسبق سياسة المؤسسة تعليمات البرنامج والمشروع والتفضيلات الشخصية.</p>
      <ol className="max-h-44 overflow-y-auto space-y-2">{previewScope === pinScope && historyPreview.map((item, index) =>
        <li key={index} className="whitespace-pre-wrap break-words"><strong>{item.role === 'user' ? 'أنت' : 'المساعد'}</strong> {item.content}</li>)}</ol>
      <label>تصحيح مرجعي لهذه المحادثة
        <textarea rows={2} maxLength={500} disabled={generation.sending} value={pinned}
          onChange={e => setPinned(e.target.value)} className="block w-full rounded-lg border border-slate-300 p-2" />
      </label>
      <p>يُضاف التصحيح إلى رسالتك عند الإرسال العادي إذا غاب عن السجل. ينتهي تثبيته عند تغيير المحادثة أو إعادة التحميل.</p>
      {pinned && <button type="button" className="min-h-11" onClick={() => setPinned('')}>إزالة التثبيت</button>}
    </details>}
    {remote && !canInclude && !historyAllowed && <small>تسمح الإدارة بالرسالة وحدها لهذا الاتصال.</small>}
    {!freeMode && Object.values(capabilities).includes(false) && <small className="basis-full text-slate-600">
      قيّدت الإدارة استخدام {[!capabilities.history && 'السجل', !capabilities.personalMemory && 'الذاكرة الشخصية',
        !capabilities.sharedMemory && 'الذاكرة المشتركة', !capabilities.projectMemory && 'ذاكرة المشروع',
        !capabilities.evidence && 'المصادر', !capabilities.agents && 'الوكلاء',
        !temporaryAllowed && 'المحادثة المؤقتة', !allowRegeneration && 'إعادة التوليد',
        !allowBranching && 'التفرّع', !formattedAnswers && 'تنسيق الردود',
        !capabilities.editorialInstructions && 'التعليمات التحريرية'].filter(Boolean).join('، ')}.
    </small>}
    {(!remote || includeInstructions) && <>
    {capabilities.personalMemory && !isTemporary && !freeMode && <label className="aiw-option-check">
      <input type="checkbox" checked={useMemory} disabled={generation.sending} onChange={event => setMemoryOptions({ scope: memoryScope, personal: event.target.checked, shared: useSharedMemory })} />
      استخدام ذاكرتي
    </label>}
    {capabilities.sharedMemory && !isTemporary && !freeMode && <label className="aiw-option-check">
      <input type="checkbox" checked={useSharedMemory} disabled={generation.sending} onChange={event => setMemoryOptions({ scope: memoryScope, shared: event.target.checked, personal: useMemory })} />
      استخدام ذاكرة العمل المشتركة
    </label>}
    {capabilities.projectMemory && projectOpen && projectThread && !isTemporary && <label className="aiw-option-check aiw-project-memory-option">
      <input type="checkbox" checked={useProjectMemory} disabled={generation.sending} onChange={event => setProjectMemoryChoice(event.target.checked ? projectMemoryScope : null)} />
      <span>استخدام ذاكرة هذا المشروع</span>
      <small>تُرفق البنود المفعّلة بعد تحقق الخادم من الصلاحية. متاحة للمحادثة الدائمة فقط.</small>
    </label>}
    </>}
    {activeRecord && !isTemporary && !freeMode && !projectOpen && capabilities.evidence && <label className="aiw-option-check">
      <input type="checkbox" checked={attachActiveRecord} disabled={generation.sending} onChange={event => {
        const checked = event.target.checked;
        setAttachActiveRecord(checked);
        if (checked && remote && canInclude && !includeInstructions) {
          setConsent({ key: contextKey, history: !!includeHistory, instructions: true });
        }
      }} />
      إرفاق السجل المفتوح تلقائيًا ({activeRecord.title})
    </label>}
    {!isTemporary && !freeMode && !projectOpen && capabilities.agents && capabilities.evidence && <label className="aiw-option-check">
      <input type="checkbox" checked={useTools} disabled={generation.sending} onChange={event => {
        const checked = event.target.checked;
        setUseTools(checked);
        if (checked && remote && canInclude && !includeInstructions) {
          setConsent({ key: contextKey, history: !!includeHistory, instructions: true });
        }
      }} />
      الاستعانة بأدوات مدار للقراءة فقط
    </label>}
    {hideLauncherButton}
  </fieldset>}
    {webAvailable && <label className="flex min-h-11 flex-wrap items-center gap-x-2 text-sm font-medium text-blue-900">
      <input type="checkbox" checked={webSearch} aria-label="بحث الويب لهذه الرسالة"
        disabled={generation.sending || (!!includeHistory && !following) || !!includeInstructions}
        onChange={event => setSkipWebFor(event.target.checked ? null : webScope)} />
      <Globe size={16} aria-hidden /> بحث الويب لهذه الرسالة
      <small className="text-slate-700">{!webSearch ? 'متوقف' : freeMode && !following
        ? 'تلقائي بعد موافقتك' : 'للأخبار الحديثة وطلبات البحث بعد موافقتك'}</small>
    </label>}
    {activeProposal && !activeProposal.reviewing && <section aria-label="اقتراح تفضيل للذاكرة" className="grid min-w-0 gap-2 rounded-lg border border-blue-200 bg-blue-50 p-3 text-sm text-slate-900">
      <p className="font-semibold">حفظ هذا التفضيل في ذاكرتك الشخصية؟</p>
      <p className="text-slate-700 wrap-anywhere">{activeProposal.note.text}</p>
      <div className="flex flex-wrap gap-2">
        <button type="button" className="min-h-11 rounded-lg border border-blue-300 px-3 font-semibold text-blue-800"
          onClick={() => { setPreferenceProposal({ ...activeProposal, reviewing: true }); changeArea('memory'); }}>مراجعة للحفظ</button>
        <button type="button" className="min-h-11 rounded-lg px-3 text-slate-700" onClick={() => setPreferenceProposal(null)}>تجاهل الاقتراح</button>
      </div>
    </section>}
    {selectedAgent && <div className="flex items-center gap-2 text-xs">
      <span>{selectedAgent.label}</span>
      <button type="button" disabled={generation.sending} onClick={() => setAgentId(null)}>العودة للمحادثة العامة</button>
    </div>}
    {(evidence.length > 0 || transcriptItems.length > 0) && <ul className="mt-2 flex flex-wrap gap-1" aria-label="أدلة مختارة للرد التالي">
      <li role="status" className="text-xs self-center">الأدلة {evidenceCount} من 6</li>
      {evidence.map(item => <li key={item.kind + ':' + item.id}>
        <button type="button" className="rounded-lg border border-blue-300 px-2 text-xs"
          aria-label={'إزالة الدليل ' + item.title} disabled={generation.sending}
          onClick={() => { if (thread) setEvidenceSelection({ scope: evidenceScope, items: evidence.filter(ref => ref.id !== item.id || ref.kind !== item.kind) }); }}>
          {item.title} <span aria-hidden="true">×</span>
        </button>
      </li>)}
      {transcriptItems.map(item => <li key={`t:${item.materialId}:${String(item.startMs ?? '')}`}>
        <button type="button" className="rounded-lg border border-emerald-300 px-2 text-xs"
          aria-label={'إزالة مقطع التفريغ ' + item.title} disabled={generation.sending}
          onClick={() => setAttachedTranscripts(prev => prev ? { ...prev, items: prev.items.filter(ref => !(ref.materialId === item.materialId && ref.startMs === item.startMs)) } : null)}>
          تفريغ: {item.title} <span aria-hidden="true">×</span>
        </button>
      </li>)}
    </ul>}
  </> : optionsOpen ? hideLauncherButton : undefined;

  const usingContext = enabled && !isTemporary && (!remote || !!includeInstructions);
  const enableInstructionsConsent = () => {
    if (remote && canInclude && !includeInstructions) setConsent({ key: contextKey, history: !!includeHistory, instructions: true });
  };
  const addableContext = !enabled || generation.sending ? [] : [
    remote && historyAllowed && !following && !includeHistory && {
      label: 'آخر الرسائل', add: () => setConsent({ key: contextKey, history: true, instructions: !!includeInstructions }),
    },
    activeRecord && !isTemporary && !freeMode && !projectOpen && capabilities.evidence && !attachActiveRecord && {
      label: 'السجل المفتوح', add: () => { setAttachActiveRecord(true); enableInstructionsConsent(); },
    },
    !isTemporary && !freeMode && !projectOpen && capabilities.agents && capabilities.evidence && !useTools && {
      label: 'أدوات مدار للقراءة فقط', add: () => { setUseTools(true); enableInstructionsConsent(); },
    },
  ].filter((item): item is { label: string; add: () => void } => !!item);
  const contextStrip = <>{canPin && pinned.trim() && <button type="button" className="block max-w-full truncate px-3 py-2 text-start text-xs underline" onClick={() => setOptionsOpen(true)}>تصحيح مثبّت للمحادثة • {pinned}</button>}<TurnContext free={freeMode} proactive={proactive} selectMode={projectOpen ? undefined : selectMode}
    starting={!threadId && !isTemporary} historyAvailable={historyAllowed} webAvailable={modelHasWeb}
    following={following} webEnabled={webSearch} localHistory={!remote && capabilities.history}
    onFollow={followKey ? () => {
      setFollowChoice({ key: followKey, active: !following });
      if (!isTemporary) {
        try {
          if (following) localStorage.setItem(followPreference, '1');
          else localStorage.removeItem(followPreference);
        } catch { /* The in-memory choice remains valid for this view. */ }
      }
      setConsent({ key: contextKey, history: false, instructions: !!includeInstructions });
    } : undefined}
    optionsOpen={optionsOpen} toggleOptions={() => setOptionsOpen(value => !value)} sending={generation.sending}
    model={enabled ? model : ''} remote={!!remote}
    personal={usingContext && useMemory} shared={usingContext && useSharedMemory} project={usingContext && useProjectMemory}
    temporary={isTemporary} history={!!includeHistory} include={usingContext}
    activeRecordAttached={!!effectiveActiveRecord} useTools={effectiveUseTools} transcriptCount={transcriptItems.length}
    addable={addableContext}
    onRemoveHistory={() => setConsent({ key: contextKey, history: false, instructions: !!includeInstructions })}
    onRemoveActiveRecord={() => setAttachActiveRecord(false)} onRemoveTools={() => setUseTools(false)}
    agent={selectedAgent?.label} evidence={evidence} domain={domain} /></>;
  const startPanel = <EditorialStart free={freeMode} newsroom={canOpenNewsroom && !projectOpen} programmes={canOpenProgrammes && (!projectOpen || domain === 'programmes')}
    reviews={canReviewEditorial && !projectOpen} domain={domain} project={projectOpen}
    changeArea={changeArea} />;
  const contextTitle = Object.hasOwn(contextualLabels, screen) ? contextualLabels[screen] : undefined;
  const starter = Object.hasOwn(pageStarters, screen) ? pageStarters[screen] : undefined;
  const contextualAction = newsroomContext.has(screen) && canOpenNewsroom
    ? { label: 'أدوات التحرير', open: () => changeArea('newsroom') }
    : programmeContext.has(screen) && canOpenProgrammes
      ? { label: 'أدوات إعداد البرامج', open: () => changeArea('programmes') }
      : undefined;

  return <>
    {generation.review && !screenBlocked && <WorkspaceDisclosure {...generation.review} />}
    <AiWorkspaceDock
      userId={userId} dbScope={entryScope} preferenceScope={databaseId} presentation={presentation}
      availableAreas={availableAreas} area={activeArea} onAreaChange={changeArea}
      freeMode={freeMode} suggestionDomain={domain}
      proactive={proactive ? { screen, sources: evidence.length + transcriptItems.length } : undefined}
      context={contextTitle && !freeMode ? { label: contextTitle, action: contextualAction, starter } : undefined}
      renderArea={current => {
        if (current === 'reviews' && canReviewEditorial) return (
          <Suspense fallback={<p role="status">جارٍ تحميل قائمة المراجعة…</p>}>
            <div className="overflow-auto p-3"><ReviewDesk inbox /></div>
          </Suspense>
        );
        if (current === 'projects') return (
          <div className="grid min-w-0 gap-3">
          <AiWorkspaceProjects userId={userId} dbScope={entryScope} users={apiService.getUsers()}
            programId={canOpenProgrammes ? (episodeId ? apiService.getEpisodeById(episodeId)?.programId : programId) : null}
            episodeId={canOpenProgrammes ? episodeId : null} activeProjectId={referenceProjectId ?? project?.id}
            onOpenProject={next => setReferenceProjectId(next.id)}
            onOpenConversations={next => void openProjectConversations(next)} />
          {referenceProjectId && <div className="px-4 pb-4"><AiWorkspaceProjectReferences key={referenceProjectId} projectId={referenceProjectId}
            dbScope={entryScope} onNavigate={path => { onNavigate(path); setPresentation('quick'); }} /></div>}
          </div>
        );
        if (current === 'agents') return (
          <div className="grid gap-3 p-4">
            <AiWorkspaceAgentLibrary onUseOutput={useOutput} selectedProfileId={agentId} allowedProfileIds={allowedAgentIds} disabled={generation.sending}
              onSelect={profile => { setChatMode('editorial'); setAgentId(profile.id); }} onUseStarterPrompt={(profile, prompt) => {
                setChatMode('editorial'); setAgentId(profile.id);
                void copyTextToClipboard(prompt).then(ok => {
                  if (ok) { setArea('chat'); notify({ type: 'info', message: 'نُسخ الطلب المقترح. ألصقه في محرر المحادثة وعدّله قبل الإرسال.' }); }
                  else notify({ type: 'warning', message: 'تعذّر نسخ الطلب. يمكنك كتابته في المحادثة.' });
                });
              }} />
            {selectedAgent && <button type="button" className="self-start border border-slate-300 px-3 text-sm" onClick={() => setArea('chat')}>افتح المحادثة مع {selectedAgent.label}</button>}
          </div>
        );
        if (current === 'memory') return (
          <div className="min-h-0 space-y-4 overflow-auto p-4">
            <AiWorkspaceMemory userId={userId} dbScope={entryScope} initialSuggestion={activeProposal?.reviewing ? activeProposal.note : undefined}
              onSuggestionResolved={() => setPreferenceProposal(null)} />
            <AiWorkspaceSharedMemory userId={userId} dbScope={entryScope} />
          </div>
        );
        if (current !== 'knowledge') return null;
        return (
        <div className="min-h-0 overflow-auto p-4">
          {canOpenNewsroom && canOpenProgrammes && <label className="mb-4 grid gap-1 text-sm font-semibold">
            نطاق الأدلة
            <select className="min-h-11 rounded-lg border border-slate-300 bg-white px-3"
              value={evidenceWorkspace} onChange={event => setKnowledgeWorkspace(event.target.value as StudioEvidenceWorkspace)}>
              <option value="newsroom">الأخبار</option><option value="programmes">البرامج</option>
            </select>
          </label>}
          {!capabilities.evidence && <p role="status">أوقفت الإدارة إرفاق المصادر بالطلبات.</p>}
              {freeMode && <p role="status">تحوّل إلى وضع الإعداد لاختيار مصادر للرد.</p>}
              {!freeMode && !correctDesk && <p role="status" className="mb-3 text-sm">هذا المجال للاطلاع فقط. لاختيار أدلة غيّر النطاق إلى مجال المحادثة الحالية.</p>}
              {canOpenArchive && <button type="button" className="mb-3 min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-700"
            onClick={() => { onNavigate('/media-archive'); setPresentation('quick'); }}>فتح أرشيف الوسائط</button>}
          {canOpenArchive && <AiWorkspaceTranscriptSearch userId={userId} entry={entryScope}
            onAttachTranscript={thread && enabled && !isTemporary && capabilities.evidence && !freeMode && correctDesk && !projectOpen ? item => {
              if (transcriptItems.some(existing => existing.materialId === item.materialId && existing.startMs === item.startMs)) {
                notify({ type: 'info', message: 'المقطع مرفق بالفعل.' });
                return;
              }
              if (exceedsLimit(evidenceCount + 1)) return;
              if (transcriptItems.length >= 4) {
                notify({ type: 'warning', message: 'أزل مقطعًا من المقاطع الأربعة قبل إضافة آخر.' });
                return;
              }
              setAttachedTranscripts(prev => {
                const current = prev?.scope === evidenceScope ? prev.items : [];
                if (current.some(existing => existing.materialId === item.materialId && existing.startMs === item.startMs)) return prev ?? { scope: evidenceScope, items: current };
                return { scope: evidenceScope, items: [...current, item] };
              });
              notify({ type: 'info', message: `أُرفق مقطع «${item.title}» لسياق الإرسال التالي.` });
            } : undefined}
            onOpen={path => { onNavigate(path); setPresentation('quick'); }} />}
          {(canOpenNewsroom || canOpenProgrammes) && <EvidenceSearchPanel key={evidenceWorkspace} workspace={evidenceWorkspace} userId={userId} entry={entryScope}
            readOnly={!enabled || !thread || isTemporary || freeMode || !correctDesk || !capabilities.evidence} showArchive={canOpenArchive} publishedOnly allowWires={capabilities.evidence} selectedEvidence={evidence}
            onSelectionChange={items => {
              if (thread && enabled && !isTemporary && !exceedsLimit(items.length + transcriptItems.length))
                setEvidenceSelection({ scope: evidenceScope, items });
            }}
            onOpen={item => { onNavigate(item.href); setPresentation('quick'); }} />}
        </div>
        );
      }}
      onPresentationChange={setPresentation} onHide={() => setPresentation('quick')}
      onClose={closeAssistant} isBroadcastScreen={screenBlocked} isHidden={hidden || projectOpen}
      selectedThreadId={thread?.id} onSelectThread={setThread}
      messages={!projectOpen ? messages : undefined} temporary={temporary} contextStrip={contextStrip} startPanel={startPanel} composerOptions={composerOptions} localVoice={enabled}
      browserSpeech={generation.availability.browserSpeech} cloudSpeech={generation.availability.cloudSpeech} onVoiceAttempt={generation.refreshUsage}
      allowRegeneration={allowRegeneration} formattedAnswers={formattedAnswers}
      onForkMessage={allowBranching && !temporary && thread ? forkMessage : undefined} forking={forking} onUseOutput={useOutput}
      sending={generation.sending} onStop={generation.stop}
      onSend={enabled && model ? send : undefined}
      onWebSearch={webAvailable ? text => send(text, undefined, true) : undefined}
      modelHint={modelHint}
      generationNotice={generation.error ?? undefined}
      historyError={!isTemporary && historyError?.threadId === thread?.id ? historyError?.message : undefined}
      onRetryHistory={refreshHistory}
      stylebook={apiService.getSettings().editorialPublishing?.stylebook}
      quickChecks={!freeMode && !projectOpen ? quickChecksNode : undefined}
      onReport={runReport} report={projectOpen ? undefined : reportNode}
      bridgePrompt={!projectOpen ? bridgePrompt : undefined}
      onBridgePromptApplied={() => setBridgePrompt(null)}
    />
    {project && <AiWorkspaceDock key={project.id}
      userId={userId} dbScope={entryScope} preferenceScope={databaseId} presentation={presentation}
      projectId={project.id} projectTitle={project.title} suggestionDomain={domain} availableAreas={['chat', 'projects']}
      onReport={runReport} report={projectOpen ? reportNode : undefined}
      context={contextTitle ? { label: contextTitle, starter } : undefined}
      area="chat" onAreaChange={next => { if (next === 'projects') { setProjectOpen(false); setArea('projects'); } }}
      onPresentationChange={setPresentation} onHide={() => setPresentation('quick')}
      onClose={closeAssistant} isBroadcastScreen={screenBlocked} isHidden={hidden || !projectOpen}
      selectedThreadId={projectThread?.id} onSelectThread={setProjectThread}
      onDirtyChange={dirty => { projectDirty.current = dirty; }} contextStrip={contextStrip} startPanel={startPanel} composerOptions={composerOptions} localVoice={enabled}
      browserSpeech={generation.availability.browserSpeech} onVoiceAttempt={generation.refreshUsage}
      messages={projectOpen ? messages : undefined}
      allowRegeneration={allowRegeneration} formattedAnswers={formattedAnswers}
      onForkMessage={allowBranching && projectThread ? forkMessage : undefined} forking={forking} onUseOutput={useOutput}
      sending={generation.sending} onStop={generation.stop}
      onSend={enabled && model ? send : undefined}
      onWebSearch={webAvailable ? text => send(text, undefined, true) : undefined}
      modelHint={modelHint}
      generationNotice={generation.error ?? undefined}
      historyError={historyError?.threadId === projectThread?.id ? historyError?.message : undefined}
      onRetryHistory={refreshHistory}
      stylebook={apiService.getSettings().editorialPublishing?.stylebook}
    />}
  </>;
}
