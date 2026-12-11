import { z } from 'zod';

export const aiServiceProviders = ['gemini', 'openai', 'openrouter'] as const;
export const aiServiceProvider = z.enum(aiServiceProviders);
const count = z.int().min(0).max(1_000_000);
const quotaWindow = z.strictObject({ daily: count.optional(), monthly: count.optional() });
export const aiServiceQuotaScopes = ['organization', 'station', 'department', 'user', 'role', 'feature'] as const;

export const aiServicePreferencesSchema = z.strictObject({
  generationEnabled: z.boolean(),
  catalogEnabled: z.boolean(),
  checks: z.strictObject({ openai: z.boolean(), gemini: z.boolean(), openrouter: z.boolean() }),
  meteringEnabled: z.boolean(),
  reportsEnabled: z.boolean(),
  defaultProvider: aiServiceProvider.nullable(),
  models: z.strictObject({
    openai: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
    gemini: z.string().trim().min(1).max(120).regex(/^(?:models\/)?[A-Za-z0-9_-][A-Za-z0-9._-]*$/),
    openrouter: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:@-]*(?:\/[A-Za-z0-9._:@-]+)+$/),
  }),
  dailyRequests: count,
  roleLimits: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), count)
    .refine(value => Object.keys(value).length <= 128),
  scopedRequestLimits: z.strictObject({
    organization: quotaWindow.optional(), station: quotaWindow.optional(),
    department: quotaWindow.optional(), user: quotaWindow.optional(),
    role: quotaWindow.optional(), feature: quotaWindow.optional(),
  }),
  requireKnownAttemptCost: z.boolean(),
}).refine(value => !value.reportsEnabled || value.meteringEnabled);
export type AiServicePreferences = z.infer<typeof aiServicePreferencesSchema>;
