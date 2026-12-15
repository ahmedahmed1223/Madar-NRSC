import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { readAiMonetaryBudget, type AiMonetaryBudgets } from '../../src/server/aiMonetaryBudget';
import type { AiTokenTariff } from '../../src/server/aiUsagePricing';
import { estimateOpenAiWebSearchCost, openAiWebSearchCeiling } from '../../src/server/aiWebSearchPricing';
import { prepareAiAttemptRuntime } from '../../src/server/aiWorkspace/attemptGateway';
import { createTestServer } from '../helpers';

const tariff: AiTokenTariff = {
  basis: 'flat-input-output-tokens', provider: 'openai', modelId: 'gpt-4.1-mini', currency: 'USD',
  priceRef: 'fixture', pricedAt: Date.UTC(2020, 0), validUntil: Date.UTC(2099, 0),
  inputPerMillion: '2', outputPerMillion: '8', maxChargePerAttempt: '0.40',
};
const identity = { actorId: 'test-producer', stationId: null, departmentId: null, feature: 'IDEAS',
  provider: 'openai', modelId: tariff.modelId } as const;
const limits = { USD: { daily: '0.426', monthly: '1' } };
const receipt = () => Date.now() + '.' + randomUUID();

async function fixture() {
  const server = await createTestServer();
  function prepare(monetaryBudgets: AiMonetaryBudgets = limits, modelId = tariff.modelId, webSearch = true) {
    return prepareAiAttemptRuntime(server.db, {
      ...server.config, aiPersonalUsageSummaryEnabled: false,
      aiUsage: { ...server.config.aiUsage, dailyRequests: 10, requireKnownAttemptCost: false, monetaryBudgets },
      aiUsageTextTariffs: [tariff, { ...tariff, modelId: 'gpt-4.1' }],
    }, { ...identity, modelId }, { webSearch });
  }
  const budgets = () => readAiMonetaryBudget(server.db, limits);
  return { prepare, budgets, close: server.close };
}

describe('OpenAI web search monetary admission', () => {
  it('estimates priced usage without a hard ceiling and does not invent a missing or expired price', () => {
    const rate = { ...tariff, maxChargePerAttempt: undefined };
    const row = { ...identity, requestId: randomUUID(), attemptId: randomUUID(), at: Date.now(), outcome: 'success' as const,
      usage: { input: 10, output: 5, total: 15 }, cost: { kind: 'unknown' as const } };
    expect(openAiWebSearchCeiling(rate)).toBeUndefined();
    expect(estimateOpenAiWebSearchCost(row, rate, 0)).toMatchObject({ kind: 'estimated', amount: '0.00006' });
    expect(estimateOpenAiWebSearchCost(row, rate, 1)).toMatchObject({ kind: 'estimated', amount: '0.02606' });
    for (const price of [undefined, { ...rate, validUntil: row.at }, { ...rate, modelId: 'different' }]) {
      expect(estimateOpenAiWebSearchCost(row, price, 1)).toEqual({ kind: 'unknown' });
    }
  });
  it('reserves one fee and a fixed input block only for the exact mini models, otherwise a conservative context', () => {
    for (const modelId of ['gpt-4.1-mini', 'gpt-4o-mini', 'gpt-4o-mini-2024-07-18']) {
      expect(openAiWebSearchCeiling({ ...tariff, modelId })?.maximum).toBe('0.426');
    }
    expect(openAiWebSearchCeiling({ ...tariff, modelId: 'gpt-4.1' })?.maximum).toBe('0.672144');
    expect(openAiWebSearchCeiling({ ...tariff, inputPerMillion: '0.000000000001' })?.maximum).toBe('0.410000000001');
    for (const invalid of [{ currency: 'EUR' }, { provider: 'gemini' as const }, { maxChargePerAttempt: undefined },
      { validUntil: 0 }, { inputPerMillion: '0' }, { outputPerMillion: 'invalid' }]) {
      expect(openAiWebSearchCeiling({ ...tariff, ...invalid })).toBeUndefined();
    }
  });

  it('rejects unpriced or unbudgeted web calls without consuming a receipt or changing ordinary chat', async () => {
    const { prepare, budgets, close } = await fixture();
    try {
      const requestKey = receipt();
      for (const attempt of [prepare({}), prepare({ EUR: { monthly: '1' } }), prepare(limits, 'unpriced')]) {
        expect(attempt.take('PRODUCER', { requestKey })).toMatchObject({ allowed: false, budget: { blocked: 'unverified-cost' } });
        expect(attempt.canDispatchMonetary()).toBe(false);
      }
      expect(prepare({ USD: { daily: '0.425999' } }).take('PRODUCER', { requestKey })).toMatchObject({
        allowed: false, denial: 'monetary-exhausted',
      });
      expect(prepare({}, 'unpriced', false).take('PRODUCER', { requestKey }).allowed).toBe(true);
      expect(budgets()).toMatchObject({ budgets: [{ held: '0' }, { held: '0' }] });
    } finally { close(); }
  });

  it('holds both limits before dispatch, blocks overlap, and fully releases a pre-dispatch cancellation', async () => {
    const { prepare, budgets, close } = await fixture();
    try {
      const first = prepare();
      expect(first.canDispatchMonetary()).toBe(false);
      const requestKey = receipt();
      expect(first.take('PRODUCER', { requestKey }).allowed).toBe(true);
      expect(first.canDispatchMonetary()).toBe(true);
      expect(prepare().take('PRODUCER', { requestKey }).denial).toBe('request-repeated');
      expect(prepare().take('PRODUCER', {}).denial).toBe('monetary-exhausted');
      expect(budgets()).toMatchObject({ budgets: [{ held: '0.426', remaining: '0' }, { held: '0.426' }] });
      await first.accounting!.finish({ success: false, error: new Error('cancelled') });
      expect(budgets()).toMatchObject({ budgets: [{ held: '0', spent: '0', unresolved: '0' }, { held: '0' }] });
      expect(prepare().take('PRODUCER', {}).allowed).toBe(true);
    } finally { close(); }
  });

  it('does not turn a transport failure after dispatch into a refund', async () => {
    const { prepare, budgets, close } = await fixture();
    try {
      const attempt = prepare();
      expect(attempt.take('PRODUCER', {}).allowed).toBe(true);
      attempt.accounting!.markDispatched();
      await attempt.accounting!.finish({ success: false, error: new Error('connection dropped') });
      const settled = { held: '0', spent: '0', unresolved: '0.426' };
      expect(budgets()).toMatchObject({ budgets: [settled, settled] });
      expect(prepare().take('PRODUCER', {}).denial).toBe('monetary-exhausted');
    } finally { close(); }
  });

  it('keeps the variable-price hold unresolved if only the number of calls is proven', async () => {
    const { prepare, budgets, close } = await fixture();
    try {
      const attempt = prepare({ USD: { monthly: '1' } }, 'gpt-4.1');
      expect(attempt.take('PRODUCER', {}).allowed).toBe(true);
      attempt.accounting!.markDispatched();
      attempt.accounting!.observe({ usage: { input: 100, output: 25, total: 125 }, webSearchCalls: 1, cost: { kind: 'unknown' } });
      await attempt.accounting!.finish({ success: true, empty: false });
      const settled = { held: '0', spent: '0', unresolved: '0.672144' };
      expect(budgets()).toMatchObject({ budgets: [settled, settled] });
    } finally { close(); }
  });

  it.each([
    [0, 125, '0.0004', '0'],
    [1, 125, '0.0264', '0'],
    [undefined, 125, '0', '0.426'],
    [2, 125, '0', '0.426'],
    [1, 140, '0', '0.426'],
  ] as const)('settles calls=%s total=%s exactly once, retaining ambiguous charges', async (webSearchCalls, total, spent, unresolved) => {
    const { prepare, budgets, close } = await fixture();
    try {
      const attempt = prepare();
      expect(attempt.take('PRODUCER', {}).allowed).toBe(true);
      const accounting = attempt.accounting!;
      accounting.markDispatched();
      accounting.observe({ usage: { input: 100, output: 25, total }, webSearchCalls, cost: { kind: 'unknown' } });
      await accounting.finish({ success: true, empty: false });
      await accounting.finish({ success: true, empty: false });
      const settled = { held: '0', spent, unresolved };
      expect(budgets()).toMatchObject({ budgets: [settled, settled] });
    } finally { close(); }
  });
});
