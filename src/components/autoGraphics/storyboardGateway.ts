import { authClient } from '../../services/authClient';
import { dataStore } from '../../services/dataStore';
import { confirmDialog } from '../../services/dialogs';
import { apiFetch, streamApiResponse } from '../../services/http';
import {
  aiWorkspaceGenerationEvent, aiWorkspaceGenerationRequest,
  type AiWorkspaceGenerationAvailability, type WorkspaceDisclosureReview,
} from '../../shared/aiWorkspaceGeneration';
import { readEvents } from '../aiWorkspace/useAiWorkspaceGeneration';

export type StoryboardRoute = { id: string; label: string; external: boolean };

const root = '/api/v1/ai-workspace';
const offers = new WeakMap<StoryboardRoute, string>();
const changed = 'تغيّر الحساب أو صلاحية المساعد. أعد اختيار النموذج.';
const reviewError = 'تغيّرت بيانات الإرسال. راجع النص والنموذج من جديد.';
function scope() {
  const actor = authClient.getSession()?.user;
  return actor && dataStore.moduleAvailability(actor.id, 'aiWorkspace') === true
    ? dataStore.workspaceEntryScope(actor.id) : null;
}

function available(data: AiWorkspaceGenerationAvailability) {
  if (!data.enabled || data.capabilities?.temporaryChat === false) return [];
  const local = data.allowedModels.map(model => ({
    id: 'ollama:' + model, label: 'محلي · ' + model, external: false, model, provider: undefined,
  }));
  const remote = (data.remoteRoutes ?? []).filter(item => item.provider !== 'ollama').map(({ provider, model }) => ({
    id: provider + ':' + model, label: provider + ' · ' + model, external: true, model, provider,
  }));
  return [...local, ...remote];
}

const availability = (signal: AbortSignal) =>
  apiFetch<{data: AiWorkspaceGenerationAvailability}>(root + '/generation', { signal, cache: 'no-store', redirect: 'error' });

export async function storyboardRoutes(signal: AbortSignal): Promise<StoryboardRoute[]> {
  signal.throwIfAborted();
  const session = scope();
  if (!session) return [];
  const { data } = await availability(signal);
  signal.throwIfAborted();
  if (scope() !== session) throw new Error(changed);
  return available(data).map(({id, label, external}) => {
    const offered = { id, label, external };
    offers.set(offered, session);
    return offered;
  });
}

// Text only, with the same server request key, quota checks and authenticated
// event stream as temporary workspace chats. No thread, tool or saved context.
export async function requestStoryboard(route: StoryboardRoute, prompt: string, signal: AbortSignal): Promise<string> {
  const initial = scope();
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (!initial || scope() !== initial) throw new Error(changed);
  };
  assertCurrent();
  if (offers.get(route) !== initial) throw new Error(changed);
  if (!prompt.trim() || prompt.length > 12000) throw new Error('أدخل طلبًا لا يتجاوز ١٢٠٠٠ حرف.');
  const { data } = await availability(signal);
  assertCurrent();
  const selection = available(data).find(item => item.id === route.id && item.external === route.external && item.label === route.label);
  if (!selection || !data.requestKey) throw new Error('لم يعد النموذج متاحًا. حدّث قائمة النماذج.');
  const fields = aiWorkspaceGenerationRequest.parse({ model: selection.model, requestKey: data.requestKey, text: prompt });
  const options = { method: 'POST', cache: 'no-store', redirect: 'error', signal } as const;
  if (selection.external) {
    const disclosure = { includeHistory: false, includeInstructions: false };
    const { data: review } = await apiFetch<{data: WorkspaceDisclosureReview}>(root + '/temporary/review', {
      ...options, json: { ...fields, provider: selection.provider, disclosure },
    });
    assertCurrent();
    if (review.webSearch || review.requireWebSearch || review.messages?.length !== 2 ||
      review.messages[0]?.role !== 'system' || !review.messages[0].content ||
      review.messages[1]?.role !== 'user' || review.messages[1].content !== prompt ||
      !/^[0-9a-f]{64}$/.test(review.confirmation)) throw new Error(reviewError);
    const approved = await confirmDialog({
      title: 'مراجعة الإرسال إلى ' + selection.label,
      message: 'تعليمات النظام\n' + review.messages[0].content + '\n\nالنص المطلوب\n' + review.messages[1].content,
      confirmLabel: 'إرسال النص المراجع', cancelLabel: 'إلغاء', focusCancel: true,
    });
    assertCurrent();
    if (!approved) throw new Error('أُلغي إرسال النص.');
    fields.provider = selection.provider;
    fields.disclosure = { ...disclosure, confirmation: review.confirmation };
  }
  assertCurrent();
  const response = await streamApiResponse(root + '/temporary/generate', { ...options, json: fields });
  let accepted = false;
  let complete = false;
  let output = '';
  await readEvents(response, raw => {
    assertCurrent();
    const event = aiWorkspaceGenerationEvent.parse(raw);
    if (complete || (!accepted && event.type !== 'accepted')) throw new Error('ترتيب الرد غير صالح.');
    if (event.type === 'accepted') {
      if (accepted || event.model !== selection.model || !event.id) throw new Error(reviewError);
      accepted = true;
    } else if (event.type === 'interrupted') throw new Error(event.message);
    else if (event.type === 'delta') {
      if (output.length + event.text.length > 24000) throw new Error('تجاوز الرد الحد المسموح.');
      output += event.text;
    } else {
      if (event.webResult) throw new Error(reviewError);
      complete = true;
    }
  });
  assertCurrent();
  if (!complete || !output.trim()) throw new Error('لم يصل رد مكتمل من المساعد.');
  return output;
}
