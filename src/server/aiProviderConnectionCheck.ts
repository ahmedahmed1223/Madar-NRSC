import { managedGeminiModelId, type AiProvider, type AppConfig } from './config';

const openAiModels = 'https://api.openai.com/v1/models/';
const geminiModels = 'https://generativelanguage.googleapis.com/v1beta/models/';
const openRouterKey = 'https://openrouter.ai/api/v1/key';
const safeModelId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const maxResponseBytes = 64 * 1024;
const timeoutMs = 4_000;

type State = 'disabled' | 'not-configured' | 'verified' | 'key-accepted' | 'authentication-failed' | 'rate-limited' | 'timeout' | 'unavailable';
type Capability = 'model-lookup' | 'key-authentication';
type ProbeResult = { provider: AiProvider; capability: Capability; state: State };
const result = (provider: AiProvider, capability: Capability, state: State): ProbeResult => ({ provider, capability, state });
const cancel = (body: ReadableStream<Uint8Array> | null) => { void body?.cancel().catch(() => {}); };

async function boundedJson(body: ReadableStream<Uint8Array> | null): Promise<unknown> {
  if (!body) return;
  const reader = body.getReader();
  const text = new TextDecoder('utf-8', { fatal: true });
  let size = 0, payload = '';
  let complete = false;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) { complete = true; break; }
      size += value.byteLength;
      if (size > maxResponseBytes) return;
      payload += text.decode(value, { stream: true });
    }
    return JSON.parse(payload + text.decode());
  } finally {
    if (!complete) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

type ProbeTarget = {
  provider: AiProvider;
  capability: Capability;
  destination: string;
  headers: Record<string, string>;
  accepted: 'verified' | 'key-accepted';
  matches: (body: unknown) => boolean;
};

async function probe(target: ProbeTarget): Promise<ProbeResult> {
  const signal = AbortSignal.timeout(timeoutMs);
  const reply = (state: State) => result(target.provider, target.capability, state);
  try {
    const response = await fetch(target.destination, {
      method: 'GET', headers: { ...target.headers, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal,
    });
    if (!response.ok) {
      cancel(response.body);
      if (response.status === 401 || response.status === 403) return reply('authentication-failed');
      if (response.status === 429) return reply('rate-limited');
      return reply('unavailable');
    }
    if (response.status !== 200) { cancel(response.body); return reply('unavailable'); }
    return reply(target.matches(await boundedJson(response.body)) ? target.accepted : 'unavailable');
  } catch (error) {
    return reply(signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError') ? 'timeout' : 'unavailable');
  }
}

const object = (body: unknown): body is Record<string, unknown> => !!body && typeof body === 'object' && !Array.isArray(body);

async function lookupOpenAiModel(model: string, apiKey: string) {
  if (!safeModelId.test(model)) return result('openai', 'model-lookup', 'unavailable');
  return probe({
    provider: 'openai', capability: 'model-lookup', destination: openAiModels + encodeURIComponent(model),
    headers: { Authorization: 'Bearer ' + apiKey }, accepted: 'verified',
    matches: body => object(body) && body.object === 'model' && body.id === model,
  });
}

async function lookupGeminiModel(id: string | undefined, apiKey: string) {
  if (!id) return result('gemini', 'model-lookup', 'unavailable');
  return probe({
    provider: 'gemini', capability: 'model-lookup', destination: geminiModels + encodeURIComponent(id),
    headers: { 'x-goog-api-key': apiKey }, accepted: 'verified',
    matches: body => object(body) && body.name === 'models/' + id,
  });
}

function lookupOpenRouterKey(apiKey: string) {
  return probe({
    provider: 'openrouter', capability: 'key-authentication', destination: openRouterKey,
    headers: { Authorization: 'Bearer ' + apiKey }, accepted: 'key-accepted',
    matches: body => object(body) && object(body.data) &&
      typeof body.data.label === 'string' && typeof body.data.is_free_tier === 'boolean',
  });
}

export function providerProbePolicy(config: AppConfig, provider: AiProvider) {
  switch (provider) {
    case 'openai': {
      const model = config.openai.model;
      return {
        enabled: config.openAiConnectionCheckEnabled, capability: 'model-lookup' as const,
        model: safeModelId.test(model) ? model : undefined,
        canProbe: safeModelId.test(model), lookup: (secret: string) => lookupOpenAiModel(model, secret),
      };
    }
    case 'gemini': {
      const model = managedGeminiModelId(config.gemini.model);
      return {
        enabled: config.geminiConnectionCheckEnabled, capability: 'model-lookup' as const,
        model, canProbe: !!model, lookup: (secret: string) => lookupGeminiModel(model, secret),
      };
    }
    case 'openrouter':
      return {
        enabled: config.openRouterConnectionCheckEnabled, capability: 'key-authentication' as const,
        model: undefined, canProbe: true, lookup: lookupOpenRouterKey,
      };
  }
}

export function disabledProviderProbe(provider: AiProvider, capability: Capability, enabled: boolean) {
  return result(provider, capability, enabled ? 'not-configured' : 'disabled');
}

/** Legacy administrative OpenAI check, when no vault reference is selected. */
export async function checkOpenAiConnection(config: Pick<AppConfig, 'openai' | 'openAiConnectionCheckEnabled'>) {
  if (!config.openAiConnectionCheckEnabled || !config.openai.apiKey) {
    return disabledProviderProbe('openai', 'model-lookup', config.openAiConnectionCheckEnabled);
  }
  return lookupOpenAiModel(config.openai.model, config.openai.apiKey);
}
