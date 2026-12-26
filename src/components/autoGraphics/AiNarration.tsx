import { useEffect, useRef, useState } from 'react';
import { AudioLines } from 'lucide-react';
import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { ApiError, apiFetch } from '../../services/http';
import { aiWorkspaceThreadSchema, type AiWorkspaceThread } from '../../shared/aiWorkspace';
import type { AiWorkspaceGenerationAvailability } from '../../shared/aiWorkspaceGeneration';
import { AiSpeechReview } from '../aiWorkspace/AiSpeechReview';
import { projectSchema } from './project';

type Props = { onUseAudio: (file: File, text: string) => void };
type Answer = { id: string; text: string };
type Index = { threads: AiWorkspaceThread[]; models: string[] };
const base = '/api/v1/ai-workspace';
const read = <T,>(path: string, signal: AbortSignal) =>
  apiFetch<{ data: T }>(base + path, { signal, cache: 'no-store', redirect: 'error' });

// Without a project parameter these routes are scoped to the current user, station and department.
export async function narrationIndex(signal: AbortSignal): Promise<Index> {
  const { data } = await read<AiWorkspaceGenerationAvailability>('/generation', signal);
  const models = data.remoteRoutes?.filter(route => route.provider === 'openai').map(route => route.model) ?? [];
  if (!data.enabled || data.cloudSpeech !== true || data.capabilities?.history === false || !models.length) {
    return { threads: [], models: [] };
  }
  return { threads: await loadThreads(signal), models };
}

async function loadThreads(signal: AbortSignal) {
  const response = await read<unknown[]>('/threads?state=active', signal);
  return response.data.flatMap(value => {
    const parsed = aiWorkspaceThreadSchema.safeParse(value);
    return parsed.success && parsed.data.state === 'active' && !parsed.data.forkedFrom ? [parsed.data] : [];
  });
}

export async function narrationAnswers(index: Index, threadId: string, signal: AbortSignal): Promise<Answer[]> {
  if (!index.threads.some(thread => thread.id === threadId)) return [];
  const { data } = await read<{ id: string; state: string; output: string; provider: string; model: string }[]>(
    '/threads/' + encodeURIComponent(threadId) + '/turns', signal);
  return data.flatMap(turn => turn?.state === 'complete' && turn.provider === 'openai' && index.models.includes(turn.model) &&
    /^ai-turn-[a-f0-9]{64}$/.test(turn.id) && projectSchema.shape.script.safeParse(turn.output).success && turn.output.trim()
    ? [{ id: turn.id, text: turn.output }] : []).reverse();
}

function entry() {
  const user = authClient.getSession()?.user;
  return user && dataStore.moduleAvailability(user.id, 'aiWorkspace') === true ? dataStore.workspaceEntryScope(user.id) : null;
}

export function AiNarration(props: Props) {
  const scope = entry();
  return scope ? <NarrationPicker key={scope} scope={scope} {...props} /> : null;
}

export function AssistantScenes({ onChoose }: { onChoose: (text: string) => void }) {
  const scope = entry();
  const [threads, setThreads] = useState<AiWorkspaceThread[]>();
  const [answers, setAnswers] = useState<Answer[]>();
  const [message, setMessage] = useState('');
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => { request.current?.abort(); }, [scope]);
  if (!scope) return null;
  const fetchChoices = async (id?: string) => {
    request.current?.abort();
    setAnswers(undefined);
    setMessage('');
    if (id === '' || (id && !threads?.some(t => t.id === id))) return;
    const next = new AbortController();
    request.current = next;
    setMessage('جارٍ القراءة…');
    try {
      if (!id) {
        const list = await loadThreads(next.signal);
        if (entry() !== scope || next.signal.aborted) return;
        setThreads(list);
        setMessage(list.length ? '' : 'لا توجد محادثات شخصية متاحة.');
      } else {
        const result = await read<{ id: string; state: string; output: string }[]>('/threads/' + encodeURIComponent(id) + '/turns',next.signal);
        if (entry() !== scope || next.signal.aborted) return;
        const list = result.data.filter(t => t.state === 'complete' && typeof t.output === 'string' &&
          t.output.trim() && t.output.length <= 6000).map(t => ({ id: t.id, text: t.output })).reverse();
        setAnswers(list);
        setMessage(list.length ? '' : 'لا يوجد رد مكتمل حتى ٦٠٠٠ حرف.');
      }
    } catch { if (!next.signal.aborted) setMessage('تعذّرت قراءة المحادثة. راجع الوصول أو الصق النص بنفسك.'); }
  };
  return <>
    <button type="button" onClick={() => {
      if (!threads) void fetchChoices();
      else { request.current?.abort(); setThreads(undefined); setAnswers(undefined); setMessage(''); }
    }}>{threads ? 'إغلاق المحادثات' : 'استيراد ردّ من محادثاتي'}</button>
    {threads && threads.length > 0 && <select aria-label="محادثة إعداد المشاهد" defaultValue="" onChange={e => void fetchChoices(e.target.value)}>
      <option value="">اختر محادثة شخصية</option>
      {threads.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}
    </select>}
    {answers && answers.length > 0 && <select aria-label="الرد المطلوب للمشاهد" value="" onChange={e => {
      const selected = answers.find(a => a.id === e.target.value);
      if (!selected || scope !== entry()) return;
      onChoose(selected.text);
      setAnswers(undefined);
      setThreads(undefined);
    }}>
      <option value="">اختر الرد لمراجعته</option>
      {answers.map(t => <option key={t.id} value={t.id}>{t.text.slice(0,80)}</option>)}
    </select>}
    {message && <small role="status">{message}</small>}
  </>;
}

function NarrationPicker({ scope, onUseAudio }: Props & { scope: string }) {
  const [index, setIndex] = useState<Index>();
  const [thread, setThread] = useState('');
  const [answers, setAnswers] = useState<Answer[]>();
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const close = () => {
    active.current?.abort();
    active.current = null;
    setIndex(undefined);
    setThread('');
    setAnswers(undefined);
    setAnswer('');
    setBusy(false);
    setError('');
  };
  async function load(id?: string) {
    if (entry() !== scope) { close(); return; }
    active.current?.abort();
    setAnswers(undefined);
    setAnswer('');
    setThread(id ?? '');
    setError('');
    if (id === '') return;
    const request = new AbortController();
    active.current = request;
    setBusy(true);
    try {
      if (id && index) {
        const next = await narrationAnswers(index, id, request.signal);
        if (!request.signal.aborted && scope === entry()) setAnswers(next);
      } else {
        const next = await narrationIndex(request.signal);
        if (!request.signal.aborted && scope === entry()) setIndex(next);
      }
    } catch (cause) {
      if (!request.signal.aborted) setError(cause instanceof ApiError ? cause.message : 'تعذّر فتح المحادثات. أعد المحاولة.');
    } finally {
      if (active.current === request) { active.current = null; setBusy(false); }
    }
  }
  return <div className="min-w-0 space-y-2 text-xs [overflow-wrap:anywhere]">
    <button type="button" aria-expanded={!!index || busy} onClick={() => index || busy ? close() : void load()}>
      <AudioLines size={16} aria-hidden />{index || busy ? 'إغلاق اختيار التعليق' : 'تعليق صوتي من محادثاتي'}
    </button>
    {busy && <p role="status">جارٍ التحقق من الردود المتاحة…</p>}
    {error && <p role="alert">{error}</p>}
    {index && (!index.models.length ? <p role="status">القراءة السحابية غير متاحة لحسابك. يمكنك رفع ملف صوتي.</p>
      : !index.threads.length ? <p role="status">لا توجد محادثات شخصية أصلية نشطة.</p>
      : <label>المحادثة الشخصية
        <select value={thread} disabled={busy} className="w-full min-w-0" onChange={event => void load(event.target.value)}>
          <option value="">اختر محادثة</option>
          {index.threads.map(row => <option key={row.id} value={row.id}>{row.title}</option>)}
        </select>
      </label>)}
    {answers && (answers.length ? <label>رد OpenAI المكتمل
      <select className="w-full min-w-0" value={answer} onChange={event => setAnswer(event.target.value)}>
        <option value="">اختر ردًا لمراجعته</option>
        {answers.map((row, i) => <option key={row.id} value={row.id}>{i + 1}. {row.text.slice(0, 90)}</option>)}
      </select>
    </label> : <p role="status">لا يوجد رد OpenAI مكتمل من نموذج متاح ضمن حد النص البالغ ١٥٠٠ حرف.</p>)}
    {answer && <AiSpeechReview key={thread + answer} threadId={thread} outputId={answer + '-output'}
      onUseAudio={(file, text) => {
        if (scope === entry()) onUseAudio(file, text);
        close();
      }} />}
  </div>;
}
