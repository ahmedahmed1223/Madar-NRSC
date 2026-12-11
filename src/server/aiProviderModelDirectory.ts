import type { AiProvider } from './config';
import {
  anthropicModelsUrl, deepSeekModelsUrl, fetchProviderMetadata, geminiModelsUrl, openAiModelsUrl, providerMetadataHeaders,
} from './aiProviderConnectionCheck';

const maxResponseBytes = 2 * 1024 * 1024;
const maxModelIds = 500;
const modelIdPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)?$/;
const object = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === 'object' && !Array.isArray(value);
const destinations: Partial<Record<AiProvider, string>> = {
  openai: openAiModelsUrl,
  gemini: geminiModelsUrl + '?pageSize=250',
  openrouter: 'https://openrouter.ai/api/v1/models/user',
  anthropic: anthropicModelsUrl,
  deepseek: deepSeekModelsUrl,
};

type DirectoryState = 'disabled' | 'not-configured' | 'available' |
  'authentication-failed' | 'rate-limited' | 'timeout' | 'unavailable';

type TokenOffer = {
  currency: 'USD';
  unit: 'token';
  input?: string;
  output?: string;
  cacheRead?: string;
  cacheWrite?: string;
};

type DirectoryModel = {
  id: string;
  title?: string;
  contextTokens?: number;
  inputTokenLimit?: number;
  outputTokenLimit?: number;
  inputModalities?: string[];
  outputModalities?: string[];
  capabilities?: string[];
  prices?: TokenOffer;
};

export function modelDirectoryResult(provider: AiProvider, state: DirectoryState) {
  return { provider, state, models: [] as DirectoryModel[], partial: false };
}

function idFromEntry(provider: AiProvider, entry: Record<string, unknown>) {
  if (provider === 'gemini') {
    if (typeof entry.name !== 'string' || !entry.name.startsWith('models/') ||
      !Array.isArray(entry.supportedGenerationMethods) || !entry.supportedGenerationMethods.includes('generateContent')) return;
    return entry.name.slice('models/'.length);
  }
  if ((provider === 'openai' || provider === 'deepseek') && entry.object !== 'model') return;
  if (provider === 'anthropic' && entry.type !== 'model') return;
  if (typeof entry.id === 'string') return entry.id;
}

function titleText(value: unknown, apiKey: string) {
  if (typeof value !== 'string' || value.length > 160 || value.includes(apiKey) || /[<>\p{Cc}\p{Cf}]/u.test(value)) return;
  return value.trim() || undefined;
}

function tokenCount(value: unknown) {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value > 0) return value;
}

function nameList(values: unknown, apiKey: string) {
  if (!Array.isArray(values)) return;
  const names = new Set<string>();
  for (const value of values) {
    if (typeof value === 'string' && /^[A-Za-z][A-Za-z0-9_-]{0,47}$/.test(value) && !value.includes(apiKey)) names.add(value);
    if (names.size >= 32) break;
  }
  if (names.size) return [...names];
}

/** Expand a documented nonnegative per-token decimal price without binary floating-point conversion. */
function priceText(value: unknown, apiKey: string) {
  if (typeof value !== 'string' || value.length > 48 || value.includes(apiKey)) return;
  const parsed = /^(\d{1,12})(?:\.(\d{1,24}))?(?:e([+-]?\d{1,2}))?$/i.exec(value);
  if (!parsed) return;
  const [, integer, fraction = '', exponent = '0'] = parsed;
  const digits = integer + fraction;
  const point = integer.length + Number(exponent);
  if (point > 12 || digits.length - point > 24) return;
  const whole = (point > 0 ? digits.slice(0, point).padEnd(point, '0') : '0').replace(/^0+(?=\d)/, '');
  const decimal = (point <= 0 ? '0'.repeat(-point) + digits : digits.slice(point)).replace(/0+$/, '');
  return decimal ? whole + '.' + decimal : whole;
}

function openRouterOffers(value: unknown, apiKey: string): TokenOffer | undefined {
  if (!object(value)) return;
  const input = priceText(value.prompt, apiKey);
  const output = priceText(value.completion, apiKey);
  const cacheRead = priceText(value.input_cache_read, apiKey);
  const cacheWrite = priceText(value.input_cache_write, apiKey);
  if (input || output || cacheRead || cacheWrite) return { currency: 'USD', unit: 'token', input, output, cacheRead, cacheWrite };
}

function directoryModel(provider: AiProvider, entry: Record<string, unknown>, id: string, apiKey: string): DirectoryModel {
  if (provider === 'gemini') return {
    id,
    title: titleText(entry.displayName, apiKey),
    inputTokenLimit: tokenCount(entry.inputTokenLimit),
    outputTokenLimit: tokenCount(entry.outputTokenLimit),
    capabilities: nameList(entry.supportedGenerationMethods, apiKey),
  };
  if (provider === 'openrouter') {
    const architecture = object(entry.architecture) ? entry.architecture : undefined;
    const topProvider = object(entry.top_provider) ? entry.top_provider : undefined;
    return {
      id,
      title: titleText(entry.name, apiKey),
      contextTokens: tokenCount(entry.context_length),
      outputTokenLimit: tokenCount(topProvider?.max_completion_tokens),
      inputModalities: nameList(architecture?.input_modalities, apiKey),
      outputModalities: nameList(architecture?.output_modalities, apiKey),
      capabilities: nameList(entry.supported_parameters, apiKey),
      prices: openRouterOffers(entry.pricing, apiKey),
    };
  }
  if (provider === 'anthropic') {
    const supported = object(entry.capabilities) ? Object.entries(entry.capabilities)
      .filter(([, capability]) => object(capability) && capability.supported === true)
      .map(([name]) => name) : undefined;
    const capabilities = nameList(supported, apiKey);
    const inputModalities = [
      ...(capabilities?.includes('image_input') ? ['image'] : []),
      ...(capabilities?.includes('pdf_input') ? ['pdf'] : []),
    ];
    return {
      id,
      title: titleText(entry.display_name, apiKey),
      inputTokenLimit: tokenCount(entry.max_input_tokens),
      outputTokenLimit: tokenCount(entry.max_tokens),
      capabilities,
      inputModalities: inputModalities.length ? inputModalities : undefined,
    };
  }
  if (provider === 'deepseek') {
    const effort = object(entry.effort) ? nameList(entry.effort.supported_levels, apiKey) : undefined;
    const anthropicMessages = object(entry.api_capabilities) && object(entry.api_capabilities.anthropic_messages);
    const capabilities = [...(effort ? ['reasoning_effort'] : []), ...(anthropicMessages ? ['anthropic_messages'] : [])];
    return {
      id,
      title: titleText(entry.name, apiKey),
      contextTokens: tokenCount(entry.context_window),
      outputTokenLimit: tokenCount(entry.max_output_tokens),
      inputModalities: nameList(entry.input_modalities, apiKey),
      outputModalities: nameList(entry.output_modalities, apiKey),
      capabilities: capabilities.length ? capabilities : undefined,
    };
  }
  return { id };
}

/** Discover identifiers using provider metadata. This makes one read-only request. */
export async function readProviderModelDirectory(provider: AiProvider, apiKey: string) {
  const destination = destinations[provider];
  if (!destination) return modelDirectoryResult(provider, 'unavailable');
  const metadata = await fetchProviderMetadata(destination, providerMetadataHeaders(provider, apiKey), maxResponseBytes);
  if (metadata.state !== 'received') return modelDirectoryResult(provider, metadata.state);
  const { body } = metadata;
  if (!object(body) || ((provider === 'openai' || provider === 'deepseek') && body.object !== 'list')) {
    return modelDirectoryResult(provider, 'unavailable');
  }
  const entries = provider === 'gemini' ? body.models : body.data;
  if (!Array.isArray(entries)) return modelDirectoryResult(provider, 'unavailable');

  const models = new Map<string, DirectoryModel>();
  let partial = (provider === 'gemini' && typeof body.nextPageToken === 'string' && body.nextPageToken.length > 0) ||
    (provider === 'anthropic' && body.has_more === true);
  for (const entry of entries) {
    if (!object(entry)) continue;
    const id = idFromEntry(provider, entry);
    if (!id || id.length > 160 || !modelIdPattern.test(id) || id.includes(apiKey) || models.has(id)) continue;
    if (models.size === maxModelIds) { partial = true; break; }
    models.set(id, directoryModel(provider, entry, id, apiKey));
  }
  return { provider, state: 'available' as const, models: [...models.values()].sort((a, b) => a.id.localeCompare(b.id)), partial };
}
