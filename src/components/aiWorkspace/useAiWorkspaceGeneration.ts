import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, streamApiResponse } from '../../services/http';
import {
  aiWorkspaceGenerationEvent,
  type AiWorkspaceActiveRecordReference,
  type AiWorkspaceGenerationAvailability,
  type AiWorkspaceEvidenceReference,
  type WorkspaceWebResult,
} from '../../shared/aiWorkspaceGeneration';
import type { AiServiceTextRoute } from '../../shared/aiServicePreferences';
import type { WorkspaceDisclosureReview } from '../../shared/aiWorkspaceGeneration';
import type { AiWorkspaceAgentId } from '../../shared/aiWorkspaceAgents';
import type { AiWorkspaceMessage } from './AiWorkspaceDock';

const base = '/api/v1/ai-workspace';
const emptyAvailability: AiWorkspaceGenerationAvailability = { enabled: false, allowedModels: [], defaultModel: null, requestKey: '' };

function hashSystemContent(value: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return `${(hash >>> 0).toString(16)}:${value.length}`;
}

type TurnEvent = { interrupted?: boolean; model: string; instructions?: string[]; id: string; text: string; output: string; createdAt: string; webResult?: WorkspaceWebResult };
type Target = { threadId?: string; projectId?: string; temporary: boolean };
type RequestIdentity = { key: string; target: string; model: string; text: string; useMemory: boolean; evidenceKey: string };

const targetKey = ({ threadId, projectId, temporary }: Target) => temporary ? 'temporary' : JSON.stringify([projectId, threadId]);
const projectQuery = (projectId: string | undefined) => projectId ? '?' + new URLSearchParams({ project: projectId }) : '';

export async function readEvents(response: Response, onEvent: (data: unknown) => void) {
  if (!response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('تعذّرت قراءة رد المساعد.');
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      buffer += decoder.decode(value, { stream: true });
      let end = buffer.indexOf('\n\n');
      while (end >= 0) {
        const frame = buffer.slice(0, end);
        buffer = buffer.slice(end + 2);
        if (!frame.startsWith('data: ') || frame.length > 150_000) throw new Error('وصل رد غير صالح من المساعد.');
        onEvent(JSON.parse(frame.slice(6)));
        end = buffer.indexOf('\n\n');
      }
      if (buffer.length > 150_000) throw new Error('تجاوز الرد الحد المسموح.');
    }
    if (buffer.trim()) throw new Error('توقف الرد قبل اكتماله.');
  } finally {
    await reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

export function useAiWorkspaceGeneration(options: Target & { open: boolean; onArchiveRefresh: () => void }) {
  const { threadId, projectId, temporary, open, onArchiveRefresh } = options;
  const [availability, setAvailability] = useState(emptyAvailability);
  const [modelStatus, setModelStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [refreshId, setRefreshId] = useState(0);
  const retryModels = () => setRefreshId(id => id + 1);
  const refreshUsage = useRef<() => void>(() => {});
  const [review, setReview] = useState<{
    target: string; route: AiServiceTextRoute; data: WorkspaceDisclosureReview; canRemember: boolean; decide: (accept: boolean, remember?: boolean) => void;
  } | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ongoing, setOngoing] = useState<{ target: string; turn: TurnEvent } | null>(null);
  const [temporaryMessages, setTemporaryMessages] = useState<AiWorkspaceMessage[]>([]);
  const controller = useRef<AbortController | null>(null);
  const attempt = useRef<RequestIdentity | null>(null);
  const pinnedApprovals = useRef<Set<string>>(new Set());
  const [sessionApproval, setSessionApproval] = useState<string | null>(() => {
    try { return sessionStorage.getItem('madar-ai:session-review'); } catch { return null; }
  });
  const rememberScope = (scope: string | null) => {
    setSessionApproval(scope);
    try {
      if (scope) sessionStorage.setItem('madar-ai:session-review', scope);
      else sessionStorage.removeItem('madar-ai:session-review');
    } catch { /* The approval remains in this component only. */ }
  };
  const key = targetKey(options);

  useEffect(() => {
    if (!open) return;
    let current: AbortController | undefined;
    setAvailability(emptyAvailability);
    setModelStatus('loading');
    const refresh = () => {
      current?.abort();
      const request = new AbortController();
      current = request;
      void apiFetch<{ data: AiWorkspaceGenerationAvailability }>(base + '/generation' + projectQuery(temporary ? undefined : projectId), { signal: request.signal })
        .then(result => {
          if (request.signal.aborted) return;
          setAvailability(result.data);
          setModelStatus('ready');
        })
        .catch(() => {
          if (request.signal.aborted) return;
          setAvailability(emptyAvailability);
          setModelStatus('error');
        });
    };
    refresh();
    refreshUsage.current = refresh;
    const listener = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', listener);
    window.addEventListener('online', listener);
    document.addEventListener('visibilitychange', listener);
    return () => {
      refreshUsage.current = () => {};
      current?.abort();
      window.removeEventListener('focus', listener);
      window.removeEventListener('online', listener);
      document.removeEventListener('visibilitychange', listener);
    };
  }, [open, projectId, temporary, refreshId]);

  useEffect(() => {
    const reset = availability.points?.daily.resetsAt;
    if (!open || !reset) return;
    const delay = Date.parse(reset) - Date.now();
    if (delay < 0) return;
    const timer = window.setTimeout(() => refreshUsage.current(), delay + 1000);
    return () => window.clearTimeout(timer);
  }, [open, availability.points?.daily.resetsAt]);

  useEffect(() => () => controller.current?.abort(), []);

  useEffect(() => {
    if (review && (!open || review.target !== key)) review.decide(false, false);
  }, [review, key, open]);

  const stop = useCallback(() => controller.current?.abort(), []);

  const resetTemporary = useCallback(() => {
    stop();
    attempt.current = null;
    for (const item of pinnedApprovals.current) {
      if (item.startsWith('["temporary"')) pinnedApprovals.current.delete(item);
    }
    setTemporaryMessages([]);
    setOngoing(null);
    setError(null);
  }, [stop]);

  async function send(text: string, model: string, memory: boolean, options: {
    regenerateFrom?: string;
    remote?: AiServiceTextRoute;
    includeHistory?: boolean;
    includeInstructions?: boolean;
    webSearch?: boolean;
    requireWebSearch?: boolean;
    useSharedMemory?: boolean;
    useProjectMemory?: boolean;
    evidence?: readonly AiWorkspaceEvidenceReference[];
    editorialDomain?: 'news' | 'programmes';
    agent?: AiWorkspaceAgentId;
    activeRecord?: AiWorkspaceActiveRecordReference;
    useTools?: boolean;
  } = {}) {
    if (controller.current || !text.trim() || !model || !temporary && !threadId) return false;
    const request = new AbortController();
    controller.current = request;
    const remote = options.remote;
    const webSearch = options.webSearch === true;
    const requireWebSearch = options.requireWebSearch === true;
    const instructions = !remote || options.includeInstructions === true;
    const useMemory = instructions && memory && !temporary;
    const useSharedMemory = instructions && options.useSharedMemory === true && !temporary;
    const useProjectMemory = instructions && options.useProjectMemory === true && !temporary && Boolean(projectId);
    const evidence = temporary || !instructions ? [] : options.evidence ?? [];
    const editorialDomain = temporary || !instructions ? undefined : options.editorialDomain;
    const agent = temporary || !instructions ? undefined : options.agent;
    const activeRecord = temporary || !instructions ? undefined : options.activeRecord;
    const useTools = instructions && !temporary && options.useTools === true;
    let availableHistory = 8000;
    const temporaryHistory = availability.capabilities?.history !== false && temporary && (!remote || options.includeHistory) ? temporaryMessages.slice(-6).reverse().flatMap(item => {
      if (!availableHistory) return [];
      const content = item.text.slice(0, Math.min(availableHistory, 2500));
      availableHistory -= content.length;
      return content ? [{ role: item.role, text: content }] : [];
    }).reverse() : [];
    const evidenceKey = JSON.stringify([options.regenerateFrom, remote?.provider, options.includeHistory, instructions, editorialDomain, evidence, temporaryHistory, agent, activeRecord, useTools, useSharedMemory, useProjectMemory, webSearch, requireWebSearch]);
    const previous = attempt.current;
    const reusable = previous?.text === text && previous.model === model && previous.target === key && previous.useMemory === useMemory && previous.evidenceKey === evidenceKey;
    let turn: TurnEvent | null = null;
    let terminal = false;
    setSending(true);
    setError(null);
    setOngoing(null);
    try {
      // Get a fresh server-clock request key so a mobile clock in another time zone or drift cannot invalidate a new send.
      const { data } = await apiFetch<{ data: AiWorkspaceGenerationAvailability }>(base + '/generation' + projectQuery(temporary ? undefined : projectId), { signal: request.signal });
      setAvailability(data);
      setModelStatus('ready');
      if (temporary && data.capabilities?.temporaryChat === false) throw new Error('أوقفت الإدارة المحادثة المؤقتة.');
      if (options.regenerateFrom && data.capabilities?.regeneration === false) throw new Error('أوقفت الإدارة إعادة توليد الردود.');
      const currentRoute = data.remoteRoutes?.find(route => route.provider === remote?.provider && route.model === model);
      const permitted = remote ? !!currentRoute : data.allowedModels.includes(model);
      if (!data.enabled || !permitted) throw new Error('لم يعد هذا النموذج متاحًا. اختر نموذجًا آخر.');
      if (webSearch && (currentRoute?.provider !== 'openai' || !currentRoute.webSearch || options.regenerateFrom ||
        options.includeHistory || instructions || memory || useSharedMemory || useProjectMemory || evidence.length ||
        temporaryHistory.length || agent || activeRecord || editorialDomain || useTools)) {
        throw new Error('لم يعد بحث الويب متاحًا لهذه الرسالة. راجع النموذج والسياق قبل إعادة الإرسال.');
      }
      const requestKey = reusable && previous ? previous.key : data.requestKey;
      attempt.current = { key: requestKey, target: key, model, text, useMemory, evidenceKey };
      const path = temporary ? '/temporary/generate' : '/threads/' + encodeURIComponent(threadId!) + '/generate' + projectQuery(projectId);
      const fields = {
        regenerateFrom: options.regenerateFrom,
        requestKey,
        model,
        text,
        useMemory,
        useSharedMemory,
        useProjectMemory,
        evidence,
        editorialDomain,
        temporaryHistory,
        agent,
        ...(activeRecord ? { activeRecord } : {}),
        ...(useTools ? { useTools: true } : {}),
      };
      let approval;
      if (remote) {
        const disclosure = { includeHistory: !!options.includeHistory, includeInstructions: instructions, ...(webSearch && { webSearch: true }),
          ...(requireWebSearch && { requireWebSearch: true as const }) };
        const preview = await apiFetch<{ data: WorkspaceDisclosureReview }>(base + path.replace('/generate', '/review'), {
          method: 'POST', signal: request.signal, json: { ...fields, provider: remote.provider, disclosure },
        });
        if (request.signal.aborted) return false;
        if (!!preview.data.webSearch !== webSearch || !!preview.data.requireWebSearch !== requireWebSearch || webSearch && (preview.data.messages.length !== 2 ||
          preview.data.messages[1].role !== 'user' || preview.data.messages[1].content !== text)) {
          throw new Error('تغيّرت بيانات بحث الويب. راجع الرسالة قبل إعادة الإرسال.');
        }
        const systemHash = hashSystemContent(preview.data.messages[0]?.content ?? '');
        const pinKey = JSON.stringify([threadId ?? 'temporary', remote.provider, model, systemHash, !!options.includeHistory, instructions]);
        const sessionScope = !temporary && !preview.data.requireIndividualReview && preview.data.sessionScope;
        if (preview.data.requireIndividualReview) pinnedApprovals.current.clear();
        if (sessionApproval && !temporary && sessionApproval !== sessionScope) rememberScope(null);
        const canRemember = !preview.data.requireIndividualReview && (!!sessionScope ||
          (temporary && !webSearch && !options.includeHistory && !instructions && preview.data.messages.length === 2));
        let approved = canRemember && (sessionScope ? sessionApproval === sessionScope : pinnedApprovals.current.has(pinKey));
        if (!approved) {
          approved = await new Promise<boolean>(resolve => {
            let settled = false;
            const cancel = () => decide(false, false);
            const decide = (accepted: boolean, remember = false) => {
              if (settled) return;
              settled = true;
              request.signal.removeEventListener('abort', cancel);
              if (canRemember && accepted && remember) {
                if (sessionScope) rememberScope(sessionScope);
                else pinnedApprovals.current.add(pinKey);
              }
              setReview(null);
              resolve(accepted);
            };
            request.signal.addEventListener('abort', cancel, { once: true });
            setReview({ data: preview.data, route: remote, target: key, decide, canRemember });
          });
        }
        if (!approved || request.signal.aborted) { attempt.current = null; return false; }
        approval = { provider: remote.provider, disclosure: { ...disclosure, confirmation: preview.data.confirmation } };
      }
      const response = await streamApiResponse(base + path, { method: 'POST', cache: 'no-store', signal: request.signal,
        json: { ...fields, ...approval } });
      await readEvents(response, raw => {
        const event = aiWorkspaceGenerationEvent.parse(raw);
        if (terminal) throw new Error('وصلت بيانات بعد اكتمال الرد.');
        if (event.type === 'accepted') {
          if (turn) throw new Error('وصل إقرار مكرر للمحاولة.');
          turn = { model: (remote?.provider ?? "ollama") + " · " + model, instructions: event.instructions, id: event.id, createdAt: new Date(event.createdAt).toISOString(), text, output: '' };
          setOngoing({ target: key, turn });
        } else if (!turn) {
          throw new Error('تعذّر التحقق من رقم المحاولة.');
        } else if (event.type === 'delta') {
          turn = { ...turn, output: turn.output + event.text };
          if (turn.output.length > 24_000) throw new Error('تجاوز الرد الحد المسموح.');
          setOngoing({ target: key, turn });
        } else {
          terminal = true;
          attempt.current = null;
          if (event.type === 'interrupted') {
            setOngoing({ target: key, turn: { ...turn, interrupted: true } });
            throw new Error(event.message);
          }
          if (event.webResult) {
            turn = { ...turn, webResult: event.webResult };
            setOngoing({ target: key, turn });
          }
        }
      });
      if (!terminal) throw new Error('انقطع الاتصال قبل تأكيد الرد.');
      if (request.signal.aborted) return false;
      if (temporary && turn) {
        setTemporaryMessages(items => [...items, ...displayTurn(turn!)].slice(-50));
        setOngoing(null);
      }
      return true;
    } catch (failure) {
      if (!terminal) setOngoing(value => value && { ...value, turn: { ...value.turn, interrupted: true } });
      if (request.signal.aborted) {
        attempt.current = null;
        setError('أوقفت المحاولة.');
      } else {
        setError(failure instanceof Error ? failure.message : 'تعذّر إكمال الرد.');
      }
      return false;
    } finally {
      if (controller.current === request) {
        controller.current = null;
        setSending(false);
        refreshUsage.current();
        if (!temporary) onArchiveRefresh();
      }
    }
  }

  return {
    sessionApproval, forgetSession: () => rememberScope(null),
    availability, modelStatus, retryModels, refreshUsage: () => refreshUsage.current(), send, sending, stop, resetTemporary, error, review: review?.target === key && open ? review : null,
    messages: ongoing?.target === key ? displayTurn(ongoing.turn, sending) : [],
    temporaryMessages,
  };
}

function displayTurn(turn: TurnEvent, streaming = false): AiWorkspaceMessage[] {
  return [
    { id: turn.id + '-input', role: 'user', text: turn.text, createdAt: turn.createdAt },
    ...(turn.output ? [{ id: turn.id + '-output', role: 'assistant' as const, streaming, interrupted: turn.interrupted, model: turn.model, instructions: turn.instructions, webResult: turn.webResult, text: turn.output, createdAt: turn.createdAt }] : []),
  ];
}
