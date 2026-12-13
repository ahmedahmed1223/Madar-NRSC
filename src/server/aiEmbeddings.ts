import { dispatchVaultCopilot, getCopilotVaultPin, hasAiVaultSelection, lockUnmanagedCopilotCredential, type CopilotVaultPin } from './aiCredentialVault';
import { effectiveAiServiceConfig } from './aiServicePreferences';
import type { AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';

export const CLOUD_EMBEDDING_DIMS = 384;
const EMBEDDING_TIMEOUT_MS = 6_000;
const MAX_BATCH_SIZE = 64;
const MAX_INPUT_CHARS = 2_000;

export interface CloudEmbeddingTarget {
  provider: 'openai' | 'gemini';
  model: string;
  pin?: CopilotVaultPin;
  apiKey?: string;
}

export function resolveCloudEmbeddingTarget(db: NewsroomDatabase, baseConfig: AppConfig): CloudEmbeddingTarget | null {
  const effective = effectiveAiServiceConfig(db, baseConfig, false);
  if (!effective.generationEnabled) return null;
  for (const provider of ['openai', 'gemini'] as const) {
    if (!effective.config.aiProviderEnabled[provider]) continue;
    const configuredProfile = effective.config.aiCopilotVaultProfiles[provider];
    const pin = getCopilotVaultPin(db, provider, configuredProfile, 'newsroom');
    const managed = hasAiVaultSelection(db, provider, 'copilot');
    const model = provider === 'openai' ? 'text-embedding-3-small' : 'text-embedding-004';
    if (pin) return { provider, model, pin };
    if (!managed && !configuredProfile && effective.config[provider].apiKey) {
      return { provider, model, apiKey: effective.config[provider].apiKey };
    }
  }
  return null;
}

export function hasCloudEmbeddingProvider(db: NewsroomDatabase, baseConfig: AppConfig): boolean {
  return resolveCloudEmbeddingTarget(db, baseConfig) !== null;
}

function normalizeVector(raw: unknown): number[] | null {
  if (!Array.isArray(raw) || raw.length !== CLOUD_EMBEDDING_DIMS) return null;
  const out = new Array<number>(CLOUD_EMBEDDING_DIMS);
  let sumSq = 0;
  for (let i = 0; i < CLOUD_EMBEDDING_DIMS; i++) {
    const value = raw[i];
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    out[i] = value;
    sumSq += value * value;
  }
  if (sumSq <= 0) return null;
  const norm = Math.sqrt(sumSq);
  for (let i = 0; i < CLOUD_EMBEDDING_DIMS; i++) out[i] = out[i]! / norm;
  return out;
}

export function cosineSimilarity(a: readonly number[], b: readonly number[]): number {
  if (a.length !== b.length || !a.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i]!;
    const vb = b[i]!;
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  if (normA <= 0 || normB <= 0) return 0;
  return dot / Math.sqrt(normA * normB);
}

async function fetchOpenAiEmbeddings(secret: string, model: string, batch: readonly string[], signal: AbortSignal): Promise<number[][] | null> {
  const response = await fetch('https://api.openai.com/v1/embeddings', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` },
    body: JSON.stringify({ model, input: batch, dimensions: CLOUD_EMBEDDING_DIMS }),
  });
  if (!response.ok) return null;
  const payload = await response.json() as { data?: Array<{ index?: unknown; embedding?: unknown }> };
  if (!Array.isArray(payload.data) || payload.data.length !== batch.length) return null;
  const sorted = [...payload.data].sort((left, right) => Number(left.index ?? 0) - Number(right.index ?? 0));
  const out: number[][] = [];
  for (const item of sorted) {
    const vec = normalizeVector(item.embedding);
    if (!vec) return null;
    out.push(vec);
  }
  return out;
}

async function fetchGeminiEmbeddings(secret: string, model: string, batch: readonly string[], signal: AbortSignal): Promise<number[][] | null> {
  const response = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:batchEmbedContents`, {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', 'x-goog-api-key': secret },
    body: JSON.stringify({
      requests: batch.map(text => ({
        model: `models/${model}`,
        content: { parts: [{ text }] },
        outputDimensionality: CLOUD_EMBEDDING_DIMS,
      })),
    }),
  });
  if (!response.ok) return null;
  const payload = await response.json() as { embeddings?: Array<{ values?: unknown }> };
  if (!Array.isArray(payload.embeddings) || payload.embeddings.length !== batch.length) return null;
  const out: number[][] = [];
  for (const item of payload.embeddings) {
    const vec = normalizeVector(item.values);
    if (!vec) return null;
    out.push(vec);
  }
  return out;
}

async function fetchBatchWithSecret(
  target: CloudEmbeddingTarget,
  secret: string,
  cleanTexts: readonly string[],
  signal: AbortSignal,
): Promise<number[][] | null> {
  const all: number[][] = [];
  for (let start = 0; start < cleanTexts.length; start += MAX_BATCH_SIZE) {
    const batch = cleanTexts.slice(start, start + MAX_BATCH_SIZE);
    const vectors = target.provider === 'openai'
      ? await fetchOpenAiEmbeddings(secret, target.model, batch, signal)
      : await fetchGeminiEmbeddings(secret, target.model, batch, signal);
    if (!vectors) return null;
    all.push(...vectors);
  }
  return all;
}

export async function embedTexts(
  db: NewsroomDatabase,
  baseConfig: AppConfig,
  authorize: () => AuthContext | undefined,
  texts: readonly string[],
  signal?: AbortSignal,
): Promise<number[][] | null> {
  if (!texts.length || signal?.aborted) return null;
  const target = resolveCloudEmbeddingTarget(db, baseConfig);
  if (!target) return null;
  const cleanTexts = texts.map(text => text.slice(0, MAX_INPUT_CHARS).trim() || ' ');
  const combinedSignal = signal ? AbortSignal.any([signal, AbortSignal.timeout(EMBEDDING_TIMEOUT_MS)]) : AbortSignal.timeout(EMBEDDING_TIMEOUT_MS);
  try {
    if (target.pin) {
      const outcome = dispatchVaultCopilot(db, target.pin, authorize, secret => fetchBatchWithSecret(target, secret, cleanTexts, combinedSignal));
      if (outcome.kind !== 'started') return null;
      const result = await outcome.response;
      return Array.isArray(result) ? (result as number[][]) : null;
    }
    if (!target.apiKey) return null;
    const permitted = db.transaction(() => lockUnmanagedCopilotCredential(db, target.provider) && Boolean(authorize()));
    if (!permitted) return null;
    return await fetchBatchWithSecret(target, target.apiKey, cleanTexts, combinedSignal);
  } catch {
    return null;
  }
}
