import { randomUUID } from 'node:crypto';
import { AI_ATTEMPT_OUTCOMES } from '../shared/aiAdminUsageReport';
import { CopilotConnectorError } from './copilotConnectorResult';
import type { CopilotMeasurement } from './copilotMeasurement';
import type { AiUsageAttempt } from './aiUsageRollup';
import type { NewsroomDatabase } from './db';
import { logger } from './logger';
import { estimateAiUsageCost, type AiTokenTariff } from './aiUsagePricing';

type Identity = Pick<AiUsageAttempt, 'actorId' | 'stationId' | 'departmentId' | 'provider' | 'modelId' | 'feature'>;

/** Start with an unknown fact. A process loss or missing reply cannot become free usage. */
export function prepareCopilotAccounting(db: NewsroomDatabase, identity: Identity, tariffs: readonly AiTokenTariff[]) {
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
  let measurement: CopilotMeasurement | undefined;
  let fence: ReturnType<NewsroomDatabase['reserveAiUsageAttempt']> | undefined;
  return {
    reserve: () => { fence = db.reserveAiUsageAttempt(reserved); },
    observe: (report: CopilotMeasurement) => { measurement = report; },
    async finish(result: { success: true; empty: boolean } | { success: false; error: unknown }) {
      if (!fence) return;
      const classification: AiUsageAttempt['classification'] = result.success === true
        ? (result.empty ? 'valid-empty' : 'completed')
        : result.error instanceof CopilotConnectorError ? result.error.classification : undefined;
      if (!classification && !measurement) return;
      try {
        const outcome = {
          ...reserved,
          outcome: classification ? AI_ATTEMPT_OUTCOMES[classification] : 'failure' as const,
          classification,
          usage: measurement?.usage ?? {},
          latencyMs: measurement?.latencyMs,
          cost: measurement?.cost ?? { kind: 'unknown' as const },
        };
        const written = await db.settleAiUsageAttempt(fence, reserved, { ...outcome, cost: estimateAiUsageCost(outcome, tariff) });
        if (!written) logger.warn('AI accounting settlement was not confirmed');
      } catch {
        logger.warn('AI accounting settlement was not confirmed');
      }
    },
  };
}
