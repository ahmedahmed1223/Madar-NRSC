import { useCallback, useEffect, useRef, useState } from 'react';
import { Sparkles } from 'lucide-react';
import { apiService } from '../../services/api';
import { ApiError, apiFetch } from '../../services/http';
import { confirmDialog } from '../../services/dialogs';
import { notify } from '../../services/notify';
import { workspacePreferenceSuggestion } from '../../shared/aiWorkspaceMemory';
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
import { useAiWorkspaceGeneration } from './useAiWorkspaceGeneration';
import { WorkspaceDisclosure, routeKey, providerName } from './WorkspaceDisclosure';
import './AiWorkspaceHost.css';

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
const newsroomContext = new Set(['news', 'news-editor', 'stories', 'wires', 'bulletins']);
const programmeContext = new Set(['programs', 'program-detail', 'episodes', 'episode-workspace', 'rundown']);
const broadcastScreens = new Set(['onair', 'on-air', 'studio', 'studio-screen', 'wallboard', 'prompter', 'teleprompter', 'cg-newsroom']);

interface Props {
  userId: string;
  entryScope: string;
  databaseId: string;
  screen: string;
  programId?: string | null;
  episodeId?: string | null;
  canOpenNewsroom: boolean;
  canOpenProgrammes: boolean;
  canOpenArchive?: boolean;
  onNavigate: (path: string) => void;
  onUseOutput?: (text: string) => boolean;
}

interface JournalEntry {
  model?: string;
  provider?: string;
  instructions?: string[];
  id: string;
  input: string;
  output: string;
  state: 'pending' | 'complete' | 'interrupted';
  createdAt: number;
}

export default function AiWorkspaceHost({ userId, entryScope, databaseId, screen, programId, episodeId, canOpenNewsroom, canOpenProgrammes, canOpenArchive = false, onNavigate, onUseOutput }: Props) {
  const hiddenKey = 'madar-ai-workspace:hidden:' + JSON.stringify([userId, databaseId]);
  const [hidden, setHidden] = useState(() => {
    try { return localStorage.getItem(hiddenKey) === 'true'; }
    catch { return false; }
  });
  const [presentation, setPresentation] = useState<AiWorkspacePresentation>('quick');
  const [area, setArea] = useState<AiWorkspaceArea>('chat');
  const [knowledgeWorkspace, setKnowledgeWorkspace] = useState<StudioEvidenceWorkspace>(canOpenNewsroom ? 'newsroom' : 'programmes');
  const [thread, setThread] = useState<AiWorkspaceThread | null>(null);
  const [evidenceSelection, setEvidenceSelection] = useState<{ threadId: string; items: StudioEvidenceHit[] } | null>(null);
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
  const [temporary, setTemporary] = useState(false);
  const [useMemory, setUseMemory] = useState(false);
  const [useSharedMemory, setUseSharedMemory] = useState(false);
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
  const screenBlocked = broadcastScreens.has(screen);
  const hiddenControl = useRef<HTMLButtonElement>(null);
  const restoreHiddenFocus = useRef(false);
  const conversationOpen = !hidden && !screenBlocked && presentation !== 'quick' && (projectOpen || area === 'chat');
  const threadId = projectOpen ? projectThread?.id : thread?.id;
  const projectId = projectOpen ? project?.id : undefined;
  const isTemporary = temporary && !projectOpen;
  const projectMemoryScope = projectId && projectThread ? JSON.stringify([userId, databaseId, entryScope, projectId, projectThread.id]) : null;
  const useProjectMemory = projectMemoryScope !== null && projectMemoryChoice === projectMemoryScope;
  const preferenceScope = !projectOpen && !isTemporary && threadId
    ? JSON.stringify([userId, databaseId, entryScope, threadId]) : null;
  const activeProposal = preferenceScope && preferenceProposal?.scope === preferenceScope ? preferenceProposal : null;
  useEffect(() => { setProjectMemoryChoice(null); }, [projectMemoryScope]);
  useEffect(() => { setPreferenceProposal(null); }, [preferenceScope]);
  const canReadHistory = threadId !== undefined && conversationOpen && !isTemporary;
  const refreshHistory = useCallback(() => setRetry(value => value + 1), []);
  const generation = useAiWorkspaceGeneration({ threadId, projectId, temporary: isTemporary, open: conversationOpen, onArchiveRefresh: refreshHistory });
  const { enabled, allowedModels, defaultModel, allowedAgentIds = [] } = generation.availability;
  const selectedAgent = !projectOpen && !isTemporary && agentId && allowedAgentIds.includes(agentId) ? getAiWorkspaceAgentProfile(agentId) : undefined;
  const remoteRoutes = generation.availability.remoteRoutes ?? [];
  const remote = remoteRoutes.find(route => routeKey(route) === preferredModel)
    ?? (allowedModels.length ? undefined : remoteRoutes[0]);
  const model = remote?.model ?? (allowedModels.includes(preferredModel) ? preferredModel : defaultModel ?? allowedModels[0] ?? '');
  const contextKey = JSON.stringify([threadId, projectId, isTemporary, remote?.provider, model]);
  const [consent, setConsent] = useState<{ key: string; history: boolean; instructions: boolean } | null>(null);
  const canInclude = !!remote && generation.availability.remoteContext;
  // Leaving and returning to a model or conversation must not revive an old choice.
  useEffect(() => { setConsent(null); }, [contextKey, canInclude, conversationOpen]);
  const includeHistory = canInclude && consent?.key === contextKey && consent.history;
  const includeInstructions = canInclude && consent?.key === contextKey && consent.instructions && !isTemporary;

  const changeHidden = useCallback((next: boolean) => {
    setHidden(next);
    try { localStorage.setItem(hiddenKey, String(next)); }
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
        const messages = data.flatMap(({ id, input, output, createdAt, model, provider, instructions, state }) => {
          const timestamp = new Date(createdAt).toISOString();
          return [
            { id: id + '-input', role: 'user' as const, text: input, createdAt: timestamp },
            ...(output ? [{ id: id + '-output', role: 'assistant' as const, text: output, model: model && [provider, model].filter(Boolean).join(' · '),
              instructions, streaming: state === 'pending', interrupted: state === 'interrupted', createdAt: timestamp }] : []),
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

  useEffect(() => {
    if (!hidden || screenBlocked || !restoreHiddenFocus.current) return;
    restoreHiddenFocus.current = false;
    hiddenControl.current?.focus({ preventScroll: true });
  }, [hidden, screenBlocked]);

  const availableAreas: AiWorkspaceArea[] = ['chat'];
  if (canOpenNewsroom) availableAreas.push('newsroom');
  if (canOpenProgrammes) availableAreas.push('programmes');
  availableAreas.push('projects');
  if (canOpenNewsroom || canOpenProgrammes || canOpenArchive) availableAreas.push('knowledge');
  availableAreas.push('memory');
  if (allowedAgentIds.length && !isTemporary) availableAreas.push('agents');
  const activeArea = availableAreas.includes(area) ? area : 'chat';
  const evidenceWorkspace = knowledgeWorkspace === 'newsroom' && canOpenNewsroom || knowledgeWorkspace === 'programmes' && canOpenProgrammes
    ? knowledgeWorkspace : canOpenNewsroom ? 'newsroom' : 'programmes';

  const changeArea = (next: AiWorkspaceArea) => {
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
    setProject(next);
    setProjectOpen(true);
  };

  const useOutput = onUseOutput ? (text: string) => {
    if (onUseOutput(text)) setPresentation('quick');
  } : undefined;

  const closeAssistant = () => {
    restoreHiddenFocus.current = true;
    setPresentation('quick');
    changeHidden(true);
  };

  const evidence = !isTemporary && !projectOpen && evidenceSelection?.threadId === thread?.id ? evidenceSelection?.items ?? [] : [];
  const send = async (text: string, regenerateFrom?: string) => {
    const references = evidence.flatMap(item => item.kind === 'news' && item.publishedExcerpt
      ? [{ kind: 'news' as const, id: item.id, version: item.version }] : []);
    const screenDomain = canOpenProgrammes && (programmeContext.has(screen) || projectOpen && (project?.programId || project?.episodeId))
      ? 'programmes' as const : canOpenNewsroom && newsroomContext.has(screen) ? 'news' as const : undefined;
    const editorialDomain = selectedAgent && screenDomain && !selectedAgent.domains.includes(screenDomain) ? undefined : screenDomain;
    if (remote && !includeInstructions && (references.length || selectedAgent)) {
      notify({ type: 'warning', message: 'للاستعانة بالمصادر أو الوكيل اختر السياق بعد المراجعة أو استخدم النموذج المحلي.' });
      return false;
    }
    // The disclosure flags below belong to this review only, even on cancellation or failure.
    if (remote) setConsent(null);
    const sent = await generation.send(text, model, useMemory, { regenerateFrom, remote, includeHistory, includeInstructions, useSharedMemory, useProjectMemory: projectOpen && !isTemporary && useProjectMemory,
      evidence: references, editorialDomain, agent: selectedAgent?.id });
    if (sent && references.length) setEvidenceSelection(null);
    if (sent && !regenerateFrom && preferenceScope) {
      const note = workspacePreferenceSuggestion(text);
      if (note) setPreferenceProposal({ scope: preferenceScope, note, reviewing: false });
    }
    return sent;
  };

  const forkMessage = async (message: AiWorkspaceMessage) => {
    if (!threadId || isTemporary || forkInFlight.current || generation.sending) return null;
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
  const composerOptions = enabled ? <><fieldset className="aiw-generation-options">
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
    {!projectOpen && <label className="aiw-option-check">
      <input type="checkbox" checked={isTemporary} disabled={generation.sending} onChange={event => {
        generation.resetTemporary();
        setTemporary(event.target.checked);
      }} />
      محادثة مؤقتة
    </label>}
    {remote && <div className="aiw-remote-context">
      <span>{includeHistory || includeInstructions ? 'ستراجع البيانات المختارة قبل الإرسال.' : 'خارج مدار · الرسالة الحالية فقط بعد المراجعة'}</span>
      {canInclude && <label className="aiw-option-check"><input type="checkbox" disabled={generation.sending}
        checked={!!includeHistory} onChange={event => setConsent({ key: contextKey, history: event.target.checked, instructions: !!includeInstructions })} />
        إرفاق آخر الرسائل لهذه المحاولة</label>}
      {canInclude && !isTemporary && <label className="aiw-option-check"><input type="checkbox" disabled={generation.sending}
        checked={!!includeInstructions} onChange={event => setConsent({ key: contextKey, history: !!includeHistory, instructions: event.target.checked })} />
        التعليمات والمصادر المختارة</label>}
    </div>}
    {(!remote || includeInstructions) && <>
    {!isTemporary && <label className="aiw-option-check">
      <input type="checkbox" checked={useMemory} disabled={generation.sending} onChange={event => setUseMemory(event.target.checked)} />
      استخدام ذاكرتي
    </label>}
    {!isTemporary && <label className="aiw-option-check">
      <input type="checkbox" checked={useSharedMemory} disabled={generation.sending} onChange={event => setUseSharedMemory(event.target.checked)} />
      استخدام ذاكرة العمل المشتركة
    </label>}
    {projectOpen && projectThread && !isTemporary && <label className="aiw-option-check aiw-project-memory-option">
      <input type="checkbox" checked={useProjectMemory} disabled={generation.sending} onChange={event => setProjectMemoryChoice(event.target.checked ? projectMemoryScope : null)} />
      <span>استخدام ذاكرة هذا المشروع</span>
      <small>تُرفق البنود المفعّلة بعد تحقق الخادم من الصلاحية. متاحة للمحادثة الدائمة فقط.</small>
    </label>}
    </>}
  </fieldset>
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
    {evidence.length > 0 && <ul className="mt-2 flex flex-wrap gap-1" aria-label="أدلة مختارة للرد التالي">
      {evidence.map(item => <li key={item.id}>
        <button type="button" className="rounded-lg border border-blue-300 px-2 text-xs"
          aria-label={'إزالة الدليل ' + item.title} disabled={generation.sending}
          onClick={() => { if (thread) setEvidenceSelection({ threadId: thread.id, items: evidence.filter(ref => ref.id !== item.id) }); }}>
          {item.title} <span aria-hidden="true">×</span>
        </button>
      </li>)}
    </ul>}
  </> : undefined;

  const contextTitle = Object.hasOwn(contextualLabels, screen) ? contextualLabels[screen] : undefined;
  const starter = Object.hasOwn(pageStarters, screen) ? pageStarters[screen] : undefined;
  const contextualAction = newsroomContext.has(screen) && canOpenNewsroom
    ? { label: 'أدوات التحرير', open: () => changeArea('newsroom') }
    : programmeContext.has(screen) && canOpenProgrammes
      ? { label: 'أدوات إعداد البرامج', open: () => changeArea('programmes') }
      : undefined;

  return <>
    {generation.review && !screenBlocked && <WorkspaceDisclosure {...generation.review} />}
    {hidden && !screenBlocked && <button type="button" ref={hiddenControl} className="aiw-restore" aria-label="إظهار مساعد مدار"
      title="إظهار مساعد مدار (Alt+Shift+A)" onClick={() => { changeHidden(false); setPresentation('panel'); }}>
      <Sparkles size={16} aria-hidden="true" />
    </button>}
    <AiWorkspaceDock
      userId={userId} dbScope={entryScope} preferenceScope={databaseId} presentation={presentation}
      availableAreas={availableAreas} area={activeArea} onAreaChange={changeArea}
      context={contextTitle ? { label: contextTitle, action: contextualAction, starter } : undefined}
      renderArea={current => {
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
            <AiWorkspaceAgentLibrary selectedProfileId={agentId} allowedProfileIds={allowedAgentIds} disabled={generation.sending}
              onSelect={profile => setAgentId(profile.id)} onUseStarterPrompt={(profile, prompt) => {
                setAgentId(profile.id);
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
          {canOpenArchive && <button type="button" className="mb-3 min-h-11 rounded-lg border border-slate-300 px-3 text-sm font-semibold text-blue-700"
            onClick={() => { onNavigate('/media-archive'); setPresentation('quick'); }}>فتح أرشيف الوسائط</button>}
          {canOpenArchive && <AiWorkspaceTranscriptSearch userId={userId} entry={entryScope}
            onOpen={path => { onNavigate(path); setPresentation('quick'); }} />}
          {(canOpenNewsroom || canOpenProgrammes) && <EvidenceSearchPanel key={evidenceWorkspace} workspace={evidenceWorkspace} userId={userId} entry={entryScope}
            readOnly={!enabled || !thread || isTemporary} showArchive={canOpenArchive} publishedOnly selectedEvidence={evidence}
            onSelectionChange={items => { if (thread && enabled && !isTemporary) setEvidenceSelection({ threadId: thread.id, items: items.slice(-6) }); }}
            onOpen={item => { onNavigate(item.href); setPresentation('quick'); }} />}
        </div>
        );
      }}
      onPresentationChange={setPresentation} onHide={() => setPresentation('quick')}
      onClose={closeAssistant} isBroadcastScreen={screenBlocked} isHidden={hidden || projectOpen}
      selectedThreadId={thread?.id} onSelectThread={setThread}
      messages={!projectOpen ? messages : undefined} temporary={isTemporary} composerOptions={composerOptions} localVoice={enabled}
      onForkMessage={!isTemporary && thread ? forkMessage : undefined} forking={forking} onUseOutput={useOutput}
      sending={generation.sending} onStop={generation.stop}
      onSend={enabled && model ? send : undefined}
      generationNotice={generation.error ?? undefined}
      historyError={!isTemporary && historyError?.threadId === thread?.id ? historyError?.message : undefined}
      onRetryHistory={refreshHistory}
    />
    {project && <AiWorkspaceDock key={project.id}
      userId={userId} dbScope={entryScope} preferenceScope={databaseId} presentation={presentation}
      projectId={project.id} projectTitle={project.title} availableAreas={['chat', 'projects']}
      context={contextTitle ? { label: contextTitle, starter } : undefined}
      area="chat" onAreaChange={next => { if (next === 'projects') { setProjectOpen(false); setArea('projects'); } }}
      onPresentationChange={setPresentation} onHide={() => setPresentation('quick')}
      onClose={closeAssistant} isBroadcastScreen={screenBlocked} isHidden={hidden || !projectOpen}
      selectedThreadId={projectThread?.id} onSelectThread={setProjectThread}
      onDirtyChange={dirty => { projectDirty.current = dirty; }} composerOptions={composerOptions} localVoice={enabled}
      messages={projectOpen ? messages : undefined}
      onForkMessage={projectThread ? forkMessage : undefined} forking={forking} onUseOutput={useOutput}
      sending={generation.sending} onStop={generation.stop}
      onSend={enabled && model ? send : undefined}
      generationNotice={generation.error ?? undefined}
      historyError={historyError?.threadId === projectThread?.id ? historyError?.message : undefined}
      onRetryHistory={refreshHistory}
    />}
  </>;
}
