import type { AppConfig } from './config';

const openAiModels = 'https://api.openai.com/v1/models/';
const safeModelId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
export const isOpenAiLookupModel = (model: string) => safeModelId.test(model);
const maxResponseBytes = 64 * 1024;
const timeoutMs = 4_000;

type State = 'disabled' | 'not-configured' | 'verified' | 'authentication-failed' | 'rate-limited' | 'timeout' | 'unavailable';
const result = (state: State) => ({ provider: 'openai' as const, capability: 'model-lookup' as const, state });
const cancel = (body: ReadableStream<Uint8Array> | null) => { void body?.cancel().catch(() => {}); };

async function containsModel(body: ReadableStream<Uint8Array> | null, model: string) {
  if (!body) return false;
  const reader = body.getReader();
  const text = new TextDecoder('utf-8', { fatal: true });
  let size = 0, payload = '';
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { complete = true; break; }
      size += value.byteLength;
      if (size > maxResponseBytes) return false;
      payload += text.decode(value, { stream: true });
    }
    const candidate: unknown = JSON.parse(payload + text.decode());
    if (!candidate || typeof candidate !== 'object') return false;
    return 'object' in candidate && candidate.object === 'model' && 'id' in candidate && candidate.id === model;
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One authenticated model metadata lookup; not text generation or a capability guarantee. */
export async function checkOpenAiConnection(config: Pick<AppConfig, 'openai' | 'openAiConnectionCheckEnabled'>) {
  if (config.openAiConnectionCheckEnabled !== true) return result('disabled');
  const { apiKey, model } = config.openai;
  if (!apiKey) return result('not-configured');
  return lookupOpenAiModel(model, apiKey);
}

export async function lookupOpenAiModel(model: string, apiKey: string) {
  if (!isOpenAiLookupModel(model)) return result('unavailable');
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(openAiModels + encodeURIComponent(model), {
      method: 'GET', headers: { Authorization: 'Bearer ' + apiKey, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal,
    });
    if (!response.ok) {
      cancel(response.body);
      if (response.status === 401 || response.status === 403) return result('authentication-failed');
      if (response.status === 429) return result('rate-limited');
      return result('unavailable');
    }
    return result(await containsModel(response.body, model) ? 'verified' : 'unavailable');
  } catch (error) {
    return result(signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError') ? 'timeout' : 'unavailable');
  }
}
