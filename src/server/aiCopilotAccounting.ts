import { randomUUID } from 'node:crypto';
import { AI_ATTEMPT_OUTCOMES } from '../shared/aiAdminUsageReport';
import { CopilotConnectorError } from './copilotConnectorResult';
import type { CopilotMeasurement } from './copilotMeasurement';
import type { AiUsageAttempt } from './aiUsageRollup';
import type { NewsroomDatabase } from './db';
import { logger } from './logger';
import { aiAttemptCostCeiling, estimateAiUsageCost, type AiTokenTariff } from './aiUsagePricing';
import { openAiWebSearchCeiling, estimateOpenAiWebSearchCost } from './aiWebSearchPricing';
import {
  AiMonetaryLimitError, canDispatchAiMonetaryReservation, hasAiMonetaryBudgets,
  reserveAiMonetaryBudget, settleAiMonetaryBudget, type AiMonetaryBudgets,
} from './aiMonetaryBudget';

type Identity = Pick<AiUsageAttempt, 'actorId' | 'stationId' | 'departmentId' | 'provider' | 'modelId' | 'feature'>;

/** Start with an unknown fact. A process loss or missing reply cannot become free usage. */
export function prepareCopilotAccounting(db: NewsroomDatabase, identity: Identity, tariffs: readonly AiTokenTariff[],
  monetaryBudgets: AiMonetaryBudgets = {},
  { webSearch = false }: { webSearch?: boolean } = {},
) {
  const reserved: AiUsageAttempt = {
    ...identity,
    requestId: randomUUID(),
    attemptId: randomUUID(),
    at: Date.now(),
    outcome: 'unknown',
    usage: {},
    cost: { kind: 'unknown' },
  };
  const tariff = tariffs.find(rate => rate.provider === reserved.provider && rate.modelId === reserved.modelId &&
    rate.pricedAt <= reserved.at && rate.validUntil > reserved.at);
  const ceilingAt = (now: number) => {
    if (!webSearch) return aiAttemptCostCeiling(tariff, now);
    if (hasAiMonetaryBudgets({ USD: monetaryBudgets.USD })) return openAiWebSearchCeiling(tariff, now);
  };
  let measurement: CopilotMeasurement | undefined;
  let fence: ReturnType<NewsroomDatabase['reserveAiUsageAttempt']> | undefined;
  let monetary: (NonNullable<ReturnType<typeof aiAttemptCostCeiling>> & { at: number }) | undefined;
  let dispatched = false;
  return {
    reserveMonetary: () => {
      const now = Date.now();
      const ceiling = ceilingAt(now);
      if (!ceiling) throw new AiMonetaryLimitError('unverified-cost');
      const pin = { ...ceiling, at: reserved.at };
      reserveAiMonetaryBudget(db, monetaryBudgets, pin, now);
      monetary = pin;
    },
    reserve: () => { fence = db.reserveAiUsageAttempt(reserved); },
    markDispatched: () => { dispatched = true; },
    canDispatchMonetary: () => {
      const now = Date.now();
      return !!(fence && monetary && ceilingAt(now) && canDispatchAiMonetaryReservation(db, monetary, now));
    },
    observe: (report: CopilotMeasurement) => { measurement = report; },
    async finish(result: { success: true; empty: boolean } | { success: false; error: unknown }) {
      if (!fence) return;
      if (result.success === false && !dispatched) {
        try {
          const pin = monetary;
          const zeroCost: AiUsageAttempt['cost'] = pin
            ? { kind: 'actual', amount: '0', currency: pin.currency }
            : { kind: 'unknown' };
          await db.settleAiUsageAttempt(fence, reserved, {
            outcome: 'failure',
            usage: {},
            cost: zeroCost,
          }, pin ? () => {
            settleAiMonetaryBudget(db, pin, zeroCost);
          } : undefined);
        } catch {
          logger.warn('AI accounting pre-dispatch release was not confirmed');
        }
        return;
      }
      const classification: AiUsageAttempt['classification'] = result.success === true
        ? (result.empty ? 'valid-empty' : 'completed')
        : result.error instanceof CopilotConnectorError ? result.error.classification : undefined;
      if (!classification && !measurement && !webSearch) return;
      try {
        const outcome = {
          ...reserved,
          outcome: classification ? AI_ATTEMPT_OUTCOMES[classification] : 'failure' as const,
          classification,
          usage: measurement?.usage ?? {},
          latencyMs: measurement?.latencyMs,
          cost: measurement?.cost ?? { kind: 'unknown' as const },
        };
        const cost = webSearch
          ? estimateOpenAiWebSearchCost(outcome, tariff, measurement?.webSearchCalls)
          : estimateAiUsageCost(outcome, tariff);
        const pin = monetary;
        const { input, output, total } = outcome.usage;
        // A model can report billable categories the flat tariff cannot price. Keep the full hold
        // when its measured input and output do not account for all of its reported tokens.
        const completeTokens = input !== undefined && output !== undefined && total !== undefined && total - input === output;
        const budgetCost: AiUsageAttempt['cost'] = cost.kind === 'estimated' && !completeTokens ? { kind: 'unknown' } : cost;
        let ceilingBreached = false;
        const written = await db.settleAiUsageAttempt(fence, reserved, { ...outcome, cost }, pin ? () => {
          ceilingBreached = settleAiMonetaryBudget(db, pin, budgetCost);
        } : undefined);
        if (!written) logger.warn('AI accounting settlement was not confirmed');
        if (written && ceilingBreached) logger.warn('AI monetary cost ceiling breached', { provider: reserved.provider });
      } catch {
        logger.warn('AI accounting settlement was not confirmed');
      }
    },
  };
}
