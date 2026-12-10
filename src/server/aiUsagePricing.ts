import { z } from 'zod';
import { formatAiMoney, parseAiMoney } from './aiUsageMoney';
import type { AiUsageAttempt, UsageProvider } from './aiUsageRollup';

/** Trusted explicit tariffs for text usage where input and output rates do not require finer categories. */
export type AiTokenTariff = Readonly<{
  basis: 'flat-input-output-tokens';
  provider: UsageProvider;
  modelId: string;
  currency: string;
  priceRef: string;
  pricedAt: number;
  validUntil: number;
  inputPerMillion: string;
  outputPerMillion: string;
}>;

const tokensPerPriceUnit = 1_000_000n;
const priceReference = /^[A-Za-z0-9_.:-]{1,160}$/;
const unknown = { kind: 'unknown' } as const;
const rate = z.string().refine(value => parseAiMoney(value) !== null);
const date = z.iso.datetime().refine(value => Number.isFinite(Date.parse(value)));
const tariff = z.strictObject({
  provider: z.enum(['openai', 'openrouter', 'gemini']),
  modelId: z.string().regex(/^[A-Za-z0-9_.:/@-]{1,160}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  priceRef: z.string().regex(priceReference),
  pricedAt: date,
  validUntil: date,
  inputPerMillion: rate,
  outputPerMillion: rate,
}).refine(value => Date.parse(value.pricedAt) >= 0 && Date.parse(value.validUntil) > Date.parse(value.pricedAt));

export function parseAiTextTariffs(value: string | undefined): readonly AiTokenTariff[] {
  if (!value?.trim()) return [];
  try {
    const rows = z.array(tariff).max(128).parse(JSON.parse(value)).map(row => ({
      ...row, pricedAt: Date.parse(row.pricedAt), validUntil: Date.parse(row.validUntil),
    }));
    const activeUntil = new Map<string, number>();
    return rows.sort((a, b) => a.pricedAt - b.pricedAt).map(item => {
      const key = JSON.stringify([item.provider, item.modelId]);
      if ((activeUntil.get(key) ?? -1) > item.pricedAt) throw new Error('Overlapping tariff');
      activeUntil.set(key, item.validUntil);
      return { basis: 'flat-input-output-tokens', ...item } as const;
    });
  } catch {
    throw new Error('AI_USAGE_TEXT_TARIFFS must contain valid, non-overlapping tariffs');
  }
}

export function estimateAiUsageCost(row: AiUsageAttempt, tariff: AiTokenTariff | undefined): AiUsageAttempt['cost'] {
  if (row.cost.kind !== 'unknown') return row.cost;
  if (tariff?.basis !== 'flat-input-output-tokens' || tariff.provider !== row.provider || tariff.modelId !== row.modelId ||
      typeof tariff.currency !== 'string' || !/^[A-Z]{3}$/.test(tariff.currency) ||
      typeof tariff.priceRef !== 'string' || !priceReference.test(tariff.priceRef) ||
      !Number.isSafeInteger(tariff.pricedAt) || tariff.pricedAt < 0 || tariff.pricedAt > row.at ||
      !Number.isSafeInteger(tariff.validUntil) || tariff.validUntil <= row.at ||
      tariff.validUntil > 8_640_000_000_000_000) return unknown;
  const { input, output } = row.usage;
  if (input === undefined || output === undefined || !Number.isSafeInteger(input) || input < 0 ||
      !Number.isSafeInteger(output) || output < 0) return unknown;
  const inputRate = parseAiMoney(tariff.inputPerMillion);
  const outputRate = parseAiMoney(tariff.outputPerMillion);
  if (inputRate === null || outputRate === null) return unknown;
  const perMillion = inputRate * BigInt(input) + outputRate * BigInt(output);
  // An amount requiring more precision than the ledger can hold is indeterminate at this scale.
  if (perMillion % tokensPerPriceUnit !== 0n) return unknown;
  const amount = formatAiMoney(perMillion / tokensPerPriceUnit);
  if (parseAiMoney(amount) === null) return unknown;
  return { kind: 'estimated', amount, currency: tariff.currency, priceRef: tariff.priceRef, pricedAt: tariff.pricedAt };
}
