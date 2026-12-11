import { useCallback, useEffect, useRef, useState } from 'react';
import { apiFetch, streamApiResponse } from '../../services/http';
import { aiWorkspaceGenerationEvent, type AiWorkspaceGenerationAvailability, type AiWorkspaceEvidenceReference } from '../../shared/aiWorkspaceGeneration';
import type { AiWorkspaceAgentId } from '../../shared/aiWorkspaceAgents';
import type { AiWorkspaceMessage } from './AiWorkspaceDock';

const base = '/api/v1/ai-workspace';
const emptyAvailability: AiWorkspaceGenerationAvailability = { enabled: false, allowedModels: [], defaultModel: null, requestKey: '' };

type TurnEvent = { id: string; text: string; output: string; createdAt: string };
type Target = { threadId?: string; projectId?: string; temporary: boolean };
type RequestIdentity = { key: string; target: string; model: string; text: string; useMemory: boolean; evidenceKey: string };

const targetKey = ({ threadId, projectId, temporary }: Target) => temporary ? 'temporary' : JSON.stringify([projectId, threadId]);
const projectQuery = (projectId: string | undefined) => projectId ? '?' + new URLSearchParams({ project: projectId }) : '';

async function readEvents(response: Response, onEvent: (data: unknown) => void) {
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
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [instructionLabels, setInstructionLabels] = useState<{ target: string; names: string[] } | null>(null);
  const [ongoing, setOngoing] = useState<{ target: string; turn: TurnEvent } | null>(null);
  const [temporaryMessages, setTemporaryMessages] = useState<AiWorkspaceMessage[]>([]);
  const controller = useRef<AbortController | null>(null);
  const attempt = useRef<RequestIdentity | null>(null);
  const key = targetKey(options);

  useEffect(() => {
    if (!open) return;
    const request = new AbortController();
    const refresh = () => {
      void apiFetch<{ data: AiWorkspaceGenerationAvailability }>(base + '/generation' + projectQuery(temporary ? undefined : projectId), { signal: request.signal })
        .then(result => { if (!request.signal.aborted) setAvailability(result.data); })
        .catch(() => { if (!request.signal.aborted) setAvailability(emptyAvailability); });
    };
    refresh();
    const listener = () => { if (document.visibilityState === 'visible') refresh(); };
    window.addEventListener('focus', listener);
    return () => { request.abort(); window.removeEventListener('focus', listener); };
  }, [open, projectId, temporary]);

  useEffect(() => () => controller.current?.abort(), []);

  const stop = useCallback(() => controller.current?.abort(), []);

  function resetTemporary() {
    stop();
    attempt.current = null;
    setTemporaryMessages([]);
    setOngoing(null);
    setError(null);
  }

  async function send(text: string, model: string, memory: boolean, options: { useSharedMemory?: boolean; useProjectMemory?: boolean; evidence?: readonly AiWorkspaceEvidenceReference[]; editorialDomain?: 'news' | 'programmes'; agent?: AiWorkspaceAgentId } = {}) {
    if (controller.current || !text.trim() || !model || !temporary && !threadId) return false;
    const request = new AbortController();
    controller.current = request;
    const useMemory = memory && !temporary;
    const useSharedMemory = options.useSharedMemory === true && !temporary;
    const useProjectMemory = options.useProjectMemory === true && !temporary && Boolean(projectId);
    const evidence = temporary ? [] : options.evidence ?? [];
    const editorialDomain = temporary ? undefined : options.editorialDomain;
    const agent = temporary ? undefined : options.agent;
    let availableHistory = 8000;
    const temporaryHistory = temporary ? temporaryMessages.slice(-6).reverse().flatMap(item => {
      if (!availableHistory) return [];
      const content = item.text.slice(0, Math.min(availableHistory, 2500));
      availableHistory -= content.length;
      return content ? [{ role: item.role, text: content }] : [];
    }).reverse() : [];
    const evidenceKey = JSON.stringify([editorialDomain, evidence, temporaryHistory, agent, useSharedMemory, useProjectMemory]);
    const previous = attempt.current;
    const reusable = previous?.text === text && previous.model === model && previous.target === key && previous.useMemory === useMemory && previous.evidenceKey === evidenceKey;
    let turn: TurnEvent | null = null;
    let terminal = false;
    setSending(true);
    setError(null);
    setOngoing(null);
    setInstructionLabels(null);
    try {
      // Get a fresh server-clock request key so a mobile clock in another time zone or drift cannot invalidate a new send.
      const { data } = await apiFetch<{ data: AiWorkspaceGenerationAvailability }>(base + '/generation' + projectQuery(temporary ? undefined : projectId), { signal: request.signal });
      setAvailability(data);
      if (!data.enabled || !data.allowedModels.includes(model)) throw new Error('هذا النموذج المحلي غير متاح حاليًا.');
      const requestKey = reusable && previous ? previous.key : data.requestKey;
      attempt.current = { key: requestKey, target: key, model, text, useMemory, evidenceKey };
      const path = temporary ? '/temporary/generate' : '/threads/' + encodeURIComponent(threadId!) + '/generate' + projectQuery(projectId);
      const response = await streamApiResponse(base + path, { method: 'POST', cache: 'no-store', signal: request.signal,
        json: { requestKey, model, text, useMemory, useSharedMemory, useProjectMemory, evidence, editorialDomain, temporaryHistory, agent } });
      await readEvents(response, raw => {
        const event = aiWorkspaceGenerationEvent.parse(raw);
        if (terminal) throw new Error('وصلت بيانات بعد اكتمال الرد.');
        if (event.type === 'accepted') {
          if (turn) throw new Error('وصل إقرار مكرر للمحاولة.');
          turn = { id: event.id, createdAt: new Date(event.createdAt).toISOString(), text, output: '' };
          if (event.instructions?.length) setInstructionLabels({ target: key, names: event.instructions });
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
          if (event.type === 'interrupted') throw new Error(event.message);
        }
      });
      if (!terminal) throw new Error('انقطع الاتصال قبل تأكيد الرد.');
      if (temporary && turn) {
        setTemporaryMessages(items => [...items, ...displayTurn(turn!)].slice(-50));
        setOngoing(null);
      }
      return true;
    } catch (failure) {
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
        if (!temporary) onArchiveRefresh();
      }
    }
  }

  return {
    availability, send, sending, stop, resetTemporary, error,
    messages: ongoing?.target === key ? displayTurn(ongoing.turn) : [],
    temporaryMessages,
    instructionLabels: instructionLabels?.target === key ? instructionLabels.names : [],
  };
}

function displayTurn(turn: TurnEvent): AiWorkspaceMessage[] {
  return [
    { id: turn.id + '-input', role: 'user', text: turn.text, createdAt: turn.createdAt },
    ...(turn.output ? [{ id: turn.id + '-output', role: 'assistant' as const, text: turn.output, createdAt: turn.createdAt }] : []),
  ];
}
