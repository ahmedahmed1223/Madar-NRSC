import { managedGeminiModelId, type AiProvider, type AppConfig } from './config';

export const openAiModelsUrl = 'https://api.openai.com/v1/models';
export const geminiModelsUrl = 'https://generativelanguage.googleapis.com/v1beta/models';
export const anthropicModelsUrl = 'https://api.anthropic.com/v1/models';
export const deepSeekModelsUrl = 'https://api.deepseek.com/models';
const openRouterKey = 'https://openrouter.ai/api/v1/key';
const safeModelId = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const maxResponseBytes = 64 * 1024;
const timeoutMs = 4_000;

type State = 'disabled' | 'not-configured' | 'verified' | 'key-accepted' | 'authentication-failed' | 'rate-limited' | 'timeout' | 'unavailable';
type Capability = 'model-lookup' | 'key-authentication';
type ProbeResult = { provider: AiProvider; capability: Capability; state: State };
const result = (provider: AiProvider, capability: Capability, state: State): ProbeResult => ({ provider, capability, state });
const cancel = (body: ReadableStream<Uint8Array> | null) => { void body?.cancel().catch(() => {}); };

async function boundedJson(body: ReadableStream<Uint8Array> | null, limit: number): Promise<unknown> {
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
      if (size > limit) return;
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

type MetadataFailure = 'authentication-failed' | 'rate-limited' | 'timeout' | 'unavailable';
type MetadataResponse = { state: 'received'; body: unknown } | { state: MetadataFailure };

export async function fetchProviderMetadata(
  destination: string, headers: Record<string, string>, limit = maxResponseBytes,
): Promise<MetadataResponse> {
  const signal = AbortSignal.timeout(timeoutMs);
  try {
    const response = await fetch(destination, {
      method: 'GET', headers: { ...headers, Accept: 'application/json' },
      redirect: 'error', cache: 'no-store', signal,
    });
    if (response.status !== 200) {
      cancel(response.body);
      if (response.status === 401 || response.status === 403) return { state: 'authentication-failed' };
      if (response.status === 429) return { state: 'rate-limited' };
      if (response.status === 408 || response.status === 504) return { state: 'timeout' };
      return { state: 'unavailable' };
    }
    const body = await boundedJson(response.body, limit);
    return body === undefined ? { state: 'unavailable' } : { state: 'received', body };
  } catch (error) {
    return { state: signal.aborted || (error instanceof DOMException && error.name === 'TimeoutError') ? 'timeout' : 'unavailable' };
  }
}

async function probe(target: ProbeTarget): Promise<ProbeResult> {
  const metadata = await fetchProviderMetadata(target.destination, target.headers);
  const state = metadata.state === 'received' ? (target.matches(metadata.body) ? target.accepted : 'unavailable') : metadata.state;
  return result(target.provider, target.capability, state);
}

const object = (body: unknown): body is Record<string, unknown> => !!body && typeof body === 'object' && !Array.isArray(body);

export function providerMetadataHeaders(provider: AiProvider, apiKey: string): Record<string, string> {
  if (provider === 'gemini') return { 'x-goog-api-key': apiKey };
  if (provider === 'anthropic') return { 'x-api-key': apiKey, 'anthropic-version': '2023-06-01' };
  return { Authorization: 'Bearer ' + apiKey };
}

async function lookupOpenAiModel(model: string, apiKey: string) {
  if (!safeModelId.test(model)) return result('openai', 'model-lookup', 'unavailable');
  return probe({
    provider: 'openai', capability: 'model-lookup', destination: openAiModelsUrl + '/' + encodeURIComponent(model),
    headers: providerMetadataHeaders('openai', apiKey), accepted: 'verified',
    matches: body => object(body) && body.object === 'model' && body.id === model,
  });
}

async function lookupGeminiModel(id: string | undefined, apiKey: string) {
  if (!id) return result('gemini', 'model-lookup', 'unavailable');
  return probe({
    provider: 'gemini', capability: 'model-lookup', destination: geminiModelsUrl + '/' + encodeURIComponent(id),
    headers: providerMetadataHeaders('gemini', apiKey), accepted: 'verified',
    matches: body => object(body) && body.name === 'models/' + id,
  });
}

function lookupOpenRouterKey(apiKey: string) {
  return probe({
    provider: 'openrouter', capability: 'key-authentication', destination: openRouterKey,
    headers: providerMetadataHeaders('openrouter', apiKey), accepted: 'key-accepted',
    matches: body => object(body) && object(body.data) &&
      typeof body.data.label === 'string' && typeof body.data.is_free_tier === 'boolean',
  });
}

function lookupAnthropicModel(model: string, apiKey: string) {
  if (!safeModelId.test(model)) return Promise.resolve(result('anthropic', 'model-lookup', 'unavailable'));
  return probe({
    provider: 'anthropic', capability: 'model-lookup', destination: anthropicModelsUrl + '/' + encodeURIComponent(model),
    headers: providerMetadataHeaders('anthropic', apiKey), accepted: 'verified',
    // This endpoint also resolves submitted aliases to their canonical model ID.
    matches: body => object(body) && body.type === 'model' && typeof body.id === 'string' && safeModelId.test(body.id),
  });
}

function lookupDeepSeekModel(model: string, apiKey: string) {
  if (!safeModelId.test(model)) return Promise.resolve(result('deepseek', 'model-lookup', 'unavailable'));
  return probe({
    provider: 'deepseek', capability: 'model-lookup', destination: deepSeekModelsUrl,
    headers: providerMetadataHeaders('deepseek', apiKey), accepted: 'verified',
    matches: body => object(body) && body.object === 'list' && Array.isArray(body.data) &&
      body.data.some(entry => object(entry) && entry.object === 'model' && entry.id === model),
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
    case 'anthropic':
    case 'deepseek': {
      const model = config[provider].model;
      const canProbe = safeModelId.test(model);
      const lookup = provider === 'anthropic' ? lookupAnthropicModel : lookupDeepSeekModel;
      return {
        enabled: provider === 'anthropic' ? config.anthropicConnectionCheckEnabled : config.deepSeekConnectionCheckEnabled,
        capability: 'model-lookup' as const, model: canProbe ? model : undefined, canProbe,
        lookup: (secret: string) => lookup(model, secret),
      };
    }
    default:
      return {
        enabled: false, capability: 'model-lookup' as const, canProbe: false, model: undefined,
        lookup: async (_secret: string) => disabledProviderProbe(provider, 'model-lookup', false),
      };
  }
}

export function disabledProviderProbe(provider: AiProvider, capability: Capability, enabled: boolean) {
  return result(provider, capability, enabled ? 'not-configured' : 'disabled');
}

/** Server-configured administrative key when the provider has no vault selection. */
export function environmentProviderCheckKey(config: AppConfig, provider: AiProvider) {
  if (provider === 'openai' || provider === 'anthropic' || provider === 'deepseek') return config[provider].apiKey;
}
