import { formatAiMoney, parseAiMoney } from './aiUsageMoney';
import { aiAttemptCostCeiling, estimateAiUsageCost, type AiTokenTariff } from './aiUsagePricing';
import type { AiUsageAttempt } from './aiUsageRollup';

// Responses web_search (non-preview), max_tool_calls: 1. The low context preference
// is not a billing cap. Reserve the published 128k context limit for variable rates.
// https://developers.openai.com/api/docs/pricing
// https://developers.openai.com/api/docs/guides/tools-web-search
const callFee = parseAiMoney('0.01')!;
const perMillion = 1_000_000n;
const fixedBlockModel = /^gpt-(?:4o|4\.1)-mini(?:-\d{4}-\d{2}-\d{2})?$/;
const unknown = { kind: 'unknown' } as const;

export function openAiWebSearchCeiling(tariff: AiTokenTariff | undefined, at = Date.now()) {
  if (tariff?.provider !== 'openai' || tariff.currency !== 'USD') return;
  const base = aiAttemptCostCeiling(tariff, at);
  const input = parseAiMoney(tariff.inputPerMillion);
  const output = parseAiMoney(tariff.outputPerMillion);
  if (!base || !input || !output) return;
  const searchTokens = fixedBlockModel.test(tariff.modelId) ? 8_000n : 131_072n;
  // Always round the hold up to the next ledger unit.
  const search = callFee + (searchTokens * input + perMillion - 1n) / perMillion;
  const maximum = formatAiMoney(parseAiMoney(base.maximum)! + search);
  if (parseAiMoney(maximum) === null) return;
  return { ...base, maximum };
}

export function estimateOpenAiWebSearchCost(row: AiUsageAttempt, tariff: AiTokenTariff | undefined,
  calls: number | undefined,
): AiUsageAttempt['cost'] {
  const { input, output, total } = row.usage;
  // An advisory estimate needs valid prices, not the separate maximum used for hard reservations.
  if (tariff?.provider !== 'openai' || tariff.currency !== 'USD' ||
      !parseAiMoney(tariff.inputPerMillion) || !parseAiMoney(tariff.outputPerMillion) || (calls !== 0 && calls !== 1) ||
      input === undefined || output === undefined || total === undefined ||
      !Number.isSafeInteger(total) || total - input !== output) return unknown;
  const base = estimateAiUsageCost(row, tariff);
  if (base.kind !== 'estimated') return unknown;
  if (calls === 0) return base;
  // A call count alone cannot prove a variable number of search-content tokens.
  // Keep the reservation unresolved rather than reporting the ceiling as a charge.
  if (!fixedBlockModel.test(tariff.modelId)) return unknown;
  const content = 8_000n * parseAiMoney(tariff.inputPerMillion)!;
  if (content % perMillion !== 0n) return unknown;
  const amount = formatAiMoney(parseAiMoney(base.amount)! + callFee + content / perMillion);
  if (parseAiMoney(amount) === null) return unknown;
  return { ...base, amount };
}
