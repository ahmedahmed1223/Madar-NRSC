import { z } from 'zod';

export const aiMoneySchema = z.string().regex(/^(0|[1-9][0-9]{0,17})(?:\.[0-9]{1,12})?$/);

export const aiFinOpsPolicySchema = z.strictObject({
  conversationDays: z.union([z.literal(0), z.int().min(30).max(3650)]).optional(),
  monthlyEstimateUsd: aiMoneySchema.refine(value => /[1-9]/.test(value)).optional(),
  providerManagedWebSearch: z.boolean().optional(),
  retentionDays: z.union([z.literal(0), z.int().min(32).max(3650)]).nullable(),
  alertThresholds: z.array(z.int().min(1).max(100)).max(10)
    .refine(thresholds => new Set(thresholds).size === thresholds.length)
    .transform(thresholds => [...thresholds].sort((a, b) => a - b)),
});

export type AiFinOpsPolicy = z.infer<typeof aiFinOpsPolicySchema>;
export const defaultAiFinOpsPolicy: AiFinOpsPolicy = { retentionDays: null, alertThresholds: [] };

type BudgetPeriod = 'daily' | 'monthly';
export type AiBudgetAlert = {
  id: string; currency: string; period: BudgetPeriod; threshold: number; resetsAt: string;
  source?: 'monthly-estimate';
  /** Known USD costs for the monthly goal, otherwise peak budget pressure including reservations. */
  used: string;
};
type ForecastWindow = { currency: string; period: BudgetPeriod; to: string };
export type AiBudgetForecast = ForecastWindow & (
  { status: 'insufficient-history' | 'unresolved-cost' | 'unverified' } |
  { status: 'estimated'; amount: string; basis: 'recorded-capped-attempts'; from: string; knownAttempts: number }
);
export type AiFinOpsDashboard = {
  retentionDays: number;
  retentionFloor: string | null;
  /** Recorded USD only. Unknown includes attempts priced in another currency. */
  monthlyEstimate?: { target: string; known: string; unknown: number; resetsAt: string; incomplete?: boolean };
  spendStatus: 'available' | 'unverified';
  alerts: AiBudgetAlert[];
  forecasts: AiBudgetForecast[];
};
