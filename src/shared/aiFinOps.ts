import { z } from 'zod';

export const aiFinOpsPolicySchema = z.strictObject({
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
  /** Peak budget pressure, including reservations, in the active UTC period. */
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
  spendStatus: 'available' | 'unverified';
  alerts: AiBudgetAlert[];
  forecasts: AiBudgetForecast[];
};
