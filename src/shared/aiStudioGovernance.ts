import { z } from 'zod';

export const studioDomainSchema = z.enum(['news', 'programmes']);
export const studioScopeSchema = z.strictObject({ domain: studioDomainSchema, stationId: z.string().min(1).max(128), departmentId: z.string().min(1).max(128) });
export type StudioEditorialScope = z.infer<typeof studioScopeSchema>;

export const promptDraftSchema = z.strictObject({
  action: z.literal('save-draft'), key: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/),
  title: z.string().trim().min(2).max(100), domain: studioDomainSchema,
  scope: studioScopeSchema, body: z.string().trim().min(20).max(8000), expectedRevision: z.number().int().nonnegative(),
});
export const exemplarSchema = z.strictObject({
  action: z.literal('submit-exemplar'), title: z.string().trim().min(2).max(120), domain: studioDomainSchema,
  scope: studioScopeSchema, material: z.string().trim().min(20).max(5000), rationale: z.string().trim().min(10).max(800),
  sourceRef: z.string().trim().max(180).optional(),
});
export const exemplarReviewSchema = z.strictObject({ action: z.literal('review-exemplar'), id: z.uuid(), expectedRevision: z.number().int().positive(), decision: z.enum(['approve', 'reject']), note: z.string().trim().max(500).default('') });
export const qualityReviewSchema = z.strictObject({
  action: z.literal('review-samples'), sampleIds: z.array(z.uuid()).min(1).max(20),
  evaluation: z.strictObject({ runLabel: z.enum(['baseline','candidate-1','candidate-2']), modelLabel: z.string().trim().regex(/^(?:openai|gemini|google|openrouter|anthropic|deepseek|ollama|custom|local|azure-openai|mistral|xai)\/[A-Za-z0-9._-]{1,80}$/iu), promptKey: z.string().regex(/^[a-z0-9][a-z0-9._-]{1,63}$/).optional(), promptVersion: z.number().int().positive().optional() })
    .refine(value => (value.promptKey === undefined) === (value.promptVersion === undefined), 'promptKey and promptVersion must be supplied together'),
  rubric: z.strictObject({ citation: z.number().int().min(1).max(5), grounding: z.number().int().min(1).max(5), factualFidelity: z.number().int().min(1).max(5), arabic: z.number().int().min(1).max(5), usefulness: z.number().int().min(1).max(5) }),
  note: z.string().trim().max(800).default(''),
});

export type PromptVersion = { number: number; title: string; restoredFrom?: number; body: string; status: 'draft'|'published'|'superseded'|'rejected'; rejectedAt?: string; createdAt: string; createdBy: string; publishedAt?: string; publishedBy?: string };
export type PromptRecord = { key: string; title: string; domain: 'news'|'programmes'; scope: StudioEditorialScope; revision: number; versions: PromptVersion[]; activeVersion: number|null; changedAt: string };
export type EditorialExemplar = { id: string; title: string; domain: 'news'|'programmes'; scope: StudioEditorialScope; material: string; rationale: string; sourceRef?: string; revision: number; status: 'pending'|'approved'|'rejected'; submittedBy: string; submittedAt: string; reviewedBy?: string; reviewedAt?: string; reviewNote?: string };
export type QualityReview = { id: string; sampleIds: string[]; sampleSetId: string; domain: 'news'|'programmes'; scope: StudioEditorialScope; evaluation: { runLabel:string; modelLabel:string; promptKey?:string; promptVersion?:number }; rubric: { citation:number; grounding:number; factualFidelity:number; arabic:number; usefulness:number }; note: string; reviewedBy: string; reviewedAt: string };

export const qualityDimensions = ['citation','grounding','factualFidelity','arabic','usefulness'] as const;
export type QualityDimension = typeof qualityDimensions[number];
export const qualityDimensionLabels: Record<QualityDimension,string> = { citation:'صحة الاستشهاد', grounding:'الاستناد إلى الأدلة', factualFidelity:'حفظ الحقائق', arabic:'جودة العربية', usefulness:'فائدة المقترح' };

/** Suppress small groups so aggregates cannot expose an individual review. */
export function summarizeQuality(reviews: readonly QualityReview[], minReviews = 5) {
  const reviewerCount = new Set(reviews.map(review => review.reviewedBy)).size;
  if (reviewerCount < minReviews) return { suppressed: true as const, reviewCount: reviews.length };
  const scores = Object.fromEntries(qualityDimensions.map(key => [key, Number((reviews.reduce((sum, review) => sum + review.rubric[key], 0) / reviews.length).toFixed(2))])) as Record<QualityDimension,number>;
  return { suppressed: false as const, reviewCount: reviews.length, scores };
}

export function redactEditorialExcerpt(input: string) {
  return input.replace(/[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/giu, '[بريد محجوب]')
    .replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/gu, '[عنوان محجوب]')
    .replace(/(?:\+?\d[\d\s()-]{7,}\d)/gu, '[رقم محجوب]').slice(0, 5000);
}
