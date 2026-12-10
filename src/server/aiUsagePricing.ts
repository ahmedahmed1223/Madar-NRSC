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
