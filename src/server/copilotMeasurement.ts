import { parseAiMoney, formatAiMoney } from './aiUsageMoney';
import type { AiUsageAttempt } from './aiUsageRollup';
import type { AiProvider } from './config';

export type CopilotMeasurement = Pick<AiUsageAttempt, 'usage' | 'cost'>;

const tokenKeys = {
  openai: ['input_tokens', 'output_tokens', 'total_tokens'],
  gemini: ['promptTokenCount', 'candidatesTokenCount', 'totalTokenCount'],
  openrouter: ['prompt_tokens', 'completion_tokens', 'total_tokens'],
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

export function copilotMeasurement(provider: AiProvider, raw: unknown): CopilotMeasurement {
  const source = isRecord(raw) ? raw : {};
  const usage: CopilotMeasurement['usage'] = {};
  for (const [index, field] of (['input', 'output', 'total'] as const).entries()) {
    const value = source[tokenKeys[provider][index]];
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) usage[field] = value;
  }
  const reported = provider === 'openrouter' ? creditsInUsd(source.cost) : undefined;
  return {
    usage,
    cost: reported === undefined ? { kind: 'unknown' } : { kind: 'actual', amount: reported, currency: 'USD' },
  };
}
