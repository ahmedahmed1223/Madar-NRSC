import { z } from 'zod';
import { aiImageModels } from './aiImageModels';
import { aiFinOpsPolicySchema, aiMoneySchema as money, defaultAiFinOpsPolicy } from './aiFinOps';

export const aiHostedServiceProviders = ['gemini', 'openai', 'openrouter', 'anthropic', 'deepseek'] as const;
export const aiServiceProviders = [...aiHostedServiceProviders, 'ollama', 'custom'] as const;
export const aiServiceProvider = z.enum(aiServiceProviders);
export const aiServicePlanningModes = ['IDEAS', 'QUESTIONS', 'GUESTS'] as const;
export const aiServiceBroadcastModes = ['BROADCAST_FORMAT', 'PROMPTER_POLISH', 'LOWER_THIRDS', 'CLAIM_DIFF', 'HANDOVER_BRIEF'] as const;
export const aiServiceFeatureModes = {
  newsroom: ['TV_REWRITE', 'HEADLINES', 'ANCHOR_LEAD', 'PROOFREAD', 'BRIEF', ...aiServicePlanningModes, ...aiServiceBroadcastModes],
  programmes: aiServicePlanningModes,
} as const;

export const defaultAnthropicModel = 'claude-sonnet-5';
export const defaultDeepSeekModel = 'deepseek-flash';

export const defaultOllamaModel = 'gemma4';
export const defaultCustomModel = 'editorial-text';

export const aiEndpointModelSchemas = {
  ollama: z.string().trim().max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)?$/)
    .refine(model => !/(?:^|[:/._-])cloud(?:$|[:/._-])/i.test(model)),
  custom: z.string().trim().max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*(?:\/[A-Za-z0-9][A-Za-z0-9._:-]*)*$/),
};

const modelIds = {
  anthropic: z.string().trim().max(120).regex(/^claude-[A-Za-z0-9][A-Za-z0-9._-]*$/),
  deepseek: z.string().trim().max(120).regex(/^deepseek-[A-Za-z0-9][A-Za-z0-9._-]*$/),
  openai: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:-]*$/),
  gemini: z.string().trim().min(1).max(120).regex(/^(?:models\/)?[A-Za-z0-9_-][A-Za-z0-9._-]*$/),
  openrouter: z.string().trim().min(1).max(120).regex(/^[A-Za-z0-9][A-Za-z0-9._:@-]*(?:\/[A-Za-z0-9._:@-]+)+$/),
};
export const textRoute = z.discriminatedUnion('provider', [
  z.strictObject({ provider: z.literal('openai'), model: modelIds.openai }),
  z.strictObject({ provider: z.literal('gemini'), model: modelIds.gemini }),
  z.strictObject({ provider: z.literal('openrouter'), model: modelIds.openrouter }),
  z.strictObject({ provider: z.literal('anthropic'), model: modelIds.anthropic }),
  z.strictObject({ provider: z.literal('deepseek'), model: modelIds.deepseek }),
  z.strictObject({ provider: z.literal('ollama'), model: aiEndpointModelSchemas.ollama }),
  z.strictObject({ provider: z.literal('custom'), model: aiEndpointModelSchemas.custom }),
]).refine(({ model }) => !/(?:^|[/_-])embeddings?(?:$|[/_-])/i.test(model));
export type AiServiceTextRoute = z.infer<typeof textRoute>;
export type AiServiceFeatureStatus = Partial<Record<(typeof aiServiceFeatureModes.newsroom)[number], AiServiceTextRoute | null>>;

const date = z.iso.datetime().refine(value => Number.isFinite(Date.parse(value)));
const textTariff = z.strictObject({
  provider: aiServiceProvider,
  modelId: z.string().regex(/^[A-Za-z0-9_.:/@-]{1,160}$/),
  currency: z.string().regex(/^[A-Z]{3}$/),
  priceRef: z.string().regex(/^[A-Za-z0-9_.:-]{1,160}$/),
  pricedAt: date,
  validUntil: date,
  inputPerMillion: money,
  outputPerMillion: money,
  maxChargePerAttempt: money.refine(value => /[1-9]/.test(value)).optional(),
}).refine(value => Date.parse(value.pricedAt) >= 0 && Date.parse(value.validUntil) > Date.parse(value.pricedAt));
export const aiServiceTextTariffs = z.array(textTariff).max(128).refine(rows => {
  const until = new Map<string, number>();
  for (const row of [...rows].sort((a, b) => Date.parse(a.pricedAt) - Date.parse(b.pricedAt))) {
    const key = `${row.provider}:${row.modelId}`;
    if ((until.get(key) ?? -1) > Date.parse(row.pricedAt)) return false;
    until.set(key, Date.parse(row.validUntil));
  }
  return true;
});
export type AiServiceTextTariff = z.infer<typeof textTariff>;

const count = z.int().min(0).max(1_000_000);
const quotaWindow = z.strictObject({ daily: count.optional(), monthly: count.optional() });
export const aiServiceQuotaScopes = ['organization', 'station', 'department', 'user', 'role', 'feature'] as const;

export const aiServicePreferencesSchema = z.strictObject({
  generationEnabled: z.boolean(),
  catalogEnabled: z.boolean(),
  checks: z.strictObject({ openai: z.boolean(), gemini: z.boolean(), openrouter: z.boolean(),
    anthropic: z.boolean().default(true), deepseek: z.boolean().default(true),
  }),
  meteringEnabled: z.boolean(),
  reportsEnabled: z.boolean(),
  defaultProvider: aiServiceProvider.nullable(),
  fallbackProviders: z.array(aiServiceProvider).max(3)
    .refine(items => new Set(items).size === items.length, 'يجب عدم تكرار المزوّد الاحتياطي.')
    .default([]),
  models: z.strictObject({ ...modelIds, anthropic: modelIds.anthropic.default(defaultAnthropicModel),
    deepseek: modelIds.deepseek.default(defaultDeepSeekModel),
    ollama: aiEndpointModelSchemas.ollama.default(defaultOllamaModel),
    custom: aiEndpointModelSchemas.custom.default(defaultCustomModel),
  }),
  providerEnabled: z.strictObject({ openai: z.boolean(), gemini: z.boolean(), openrouter: z.boolean(),
    anthropic: z.boolean().default(true), deepseek: z.boolean().default(true),
    ollama: z.boolean().default(true), custom: z.boolean().default(true),
  }).default({ openai: true, gemini: true, openrouter: true, anthropic: true, deepseek: true, ollama: true, custom: true }),
  featureRoutes: z.strictObject({
    // The first permitted model is the default. Existing installations are local-only.
    images: z.array(z.strictObject({ provider: z.enum(['openai','gemini','openrouter']), model: z.string().max(120) })
      .refine(item => aiImageModels.some(m => m.provider === item.provider && m.model === item.model)))
      .max(24).refine(rows => new Set(rows.map(r => r.provider + ':' + r.model)).size === rows.length).optional(),
    assistant: textRoute.nullable().optional(),
    transcription: z.discriminatedUnion('provider', [
      z.strictObject({ provider: z.literal('openai'), model: z.literal('whisper-1') }),
      z.strictObject({ provider: z.literal('gemini'), model: modelIds.gemini.refine(id => /^(models\/)?gemini-/i.test(id)) }),
      z.strictObject({ provider: z.literal('local-whisper'), model: z.literal('whisper-local') }),
    ]).nullable().optional(),
    speech: z.enum(['browser', 'gpt-4o-mini-tts']).nullable().optional(),
    newsroom: z.partialRecord(z.enum(aiServiceFeatureModes.newsroom), textRoute.nullable()).optional(),
    programmes: z.partialRecord(z.enum(aiServiceFeatureModes.programmes), textRoute.nullable()).optional(),
  }).default({}),
  monetaryBudgets: z.strictObject({ USD: z.strictObject({
    daily: money.optional(), monthly: money.optional(),
  }).optional() }).default({}),
  textTariffs: aiServiceTextTariffs.nullable().default(null),
  finOps: aiFinOpsPolicySchema.default(defaultAiFinOpsPolicy),
  dailyRequests: count,
  pointLimits: quotaWindow.optional(),
  roleLimits: z.record(z.string().regex(/^[A-Z][A-Z0-9_]{0,39}$/), count)
    .refine(value => Object.keys(value).length <= 128),
  scopedRequestLimits: z.strictObject({
    organization: quotaWindow.optional(), station: quotaWindow.optional(),
    department: quotaWindow.optional(), user: quotaWindow.optional(),
    role: quotaWindow.optional(), feature: quotaWindow.optional(),
  }),
  requireKnownAttemptCost: z.boolean(),
}).refine(value => value.meteringEnabled ||
  !(value.reportsEnabled || value.finOps.monthlyEstimateUsd || value.finOps.providerManagedWebSearch));
export type AiServicePreferences = z.infer<typeof aiServicePreferencesSchema>;
