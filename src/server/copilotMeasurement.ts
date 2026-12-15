import { parseAiMoney, formatAiMoney } from './aiUsageMoney';
import type { AiUsageAttempt } from './aiUsageRollup';
import type { AiProvider } from './config';

export type CopilotMeasurement = Pick<AiUsageAttempt, 'usage' | 'cost' | 'latencyMs'> & {
  /** Counted only in a complete provider response. Missing does not mean zero. */
  webSearchCalls?: number;
};

/** Time a connector's completed response on the server's monotonic clock. A rejected operation supplies no sample. */
export async function measureCopilotResponse<T>(receive: () => Promise<T>) {
  const start = performance.now();
  const value = await receive();
  return { value, latencyMs: Math.round(performance.now() - start) };
}

const tokenKeys = {
  openai: ['input_tokens', 'output_tokens', 'total_tokens'],
  gemini: ['promptTokenCount', 'candidatesTokenCount', 'totalTokenCount'],
  openrouter: ['prompt_tokens', 'completion_tokens', 'total_tokens'],
  anthropic: ['input_tokens', 'output_tokens', 'total_tokens'],
  deepseek: ['prompt_tokens', 'completion_tokens', 'total_tokens'],
  ollama: ['prompt_eval_count', 'eval_count', 'total_tokens'],
  custom: ['prompt_tokens', 'completion_tokens', 'total_tokens'],
} as const;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

function creditsInUsd(value: unknown): string | undefined {
  const amount = typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1_000_000
    ? value.toFixed(12) : undefined;
  if (!amount || Number(amount) !== value) return;
  const units = parseAiMoney(amount);
  return units === null ? undefined : formatAiMoney(units);
}

export function copilotMeasurement(provider: AiProvider, raw: unknown, latencyMs?: number): CopilotMeasurement {
  const source = isRecord(raw) ? raw : {};
  const usage: CopilotMeasurement['usage'] = {};
  for (const [index, field] of (['input', 'output', 'total'] as const).entries()) {
    const value = source[tokenKeys[provider][index]];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) usage[field] = value;
  }
  const reported = provider === 'openrouter' ? creditsInUsd(source.cost) : undefined;
  return {
    usage,
    latencyMs,
    cost: reported === undefined ? { kind: 'unknown' } : { kind: 'actual', amount: reported, currency: 'USD' },
  };
}
