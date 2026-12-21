import { z } from 'zod';
import type { WorkspaceGenerationCapabilities } from './aiWorkspaceLocalSettings';
import { aiServiceProvider, type AiServiceTextRoute } from './aiServicePreferences';
import { ENTITY_ID_PATTERN } from './collections';
import { aiWorkspaceAgentIdSchema, type AiWorkspaceAgentId } from './aiWorkspaceAgents';

const entityId = z.string().regex(ENTITY_ID_PATTERN).refine(id => id !== '.' && id !== '..');

export const aiWorkspaceEvidenceReference = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('news'), id: entityId, version: z.int().positive() }),
  z.strictObject({ kind: z.literal('wire'), id: entityId, version: z.int().positive() }),
  z.strictObject({
    kind: z.literal('transcript'),
    binding: z.string().regex(/^[a-f0-9]{64}$/),
    query: z.string().trim().min(2).max(100),
    materialId: z.string().regex(/^[\w:.-]{1,200}$/).refine(id => id !== '.' && id !== '..'),
    title: z.string().trim().min(1).max(200),
    startMs: z.int().nonnegative().nullable(),
    quote: z.string().trim().min(1).max(500),
  }),
]);
export type AiWorkspaceEvidenceReference = z.infer<typeof aiWorkspaceEvidenceReference>;

export const aiWorkspaceActiveRecordReference = z.strictObject({
  kind: z.enum(['news', 'story', 'episode', 'bulletin', 'task', 'wire', 'handover']),
  id: entityId,
});
export type AiWorkspaceActiveRecordReference = z.infer<typeof aiWorkspaceActiveRecordReference>;

export function evidenceRefIdentity(item: AiWorkspaceEvidenceReference): string {
  return item.kind === 'transcript'
    ? `transcript:${item.materialId}:${String(item.startMs ?? '')}`
    : `${item.kind}:${item.id}`;
}

export const aiWorkspaceGenerationRequest = z.strictObject({
  requestKey: z.string().max(65),
  provider: aiServiceProvider.optional(),
  regenerateFrom: z.string().regex(/^ai-turn-[a-f0-9]{64}$/).optional(),
  disclosure: z.strictObject({
    webSearch: z.boolean().optional(),
    requireWebSearch: z.literal(true).optional(),
    includeHistory: z.boolean(),
    includeInstructions: z.boolean(),
    confirmation: z.string().regex(/^[a-f0-9]{64}$/).optional(),
  }).optional(),
  model: z.string().min(1).max(120),
  text: z.string().min(1).max(12_000).refine(text => text.trim().length > 0),
  useMemory: z.boolean().default(false),
  useSharedMemory: z.boolean().default(false),
  useProjectMemory: z.boolean().default(false),
  editorialDomain: z.enum(['news', 'programmes']).optional(),
  agent: aiWorkspaceAgentIdSchema.optional(),
  activeRecord: aiWorkspaceActiveRecordReference.optional(),
  useTools: z.boolean().default(false),
  temporaryHistory: z.array(z.strictObject({ role: z.enum(['user', 'assistant']), text: z.string().min(1).max(2500) }))
    .max(6).refine(items => items.reduce((size, item) => size + item.text.length, 0) <= 8000).default([]),
  evidence: z.array(aiWorkspaceEvidenceReference).max(6)
    .refine(items => new Set(items.map(evidenceRefIdentity)).size === items.length).default([]),
});
export type AiWorkspaceGenerationRequest = z.input<typeof aiWorkspaceGenerationRequest>;

export interface WorkspaceDisclosureReview {
  sessionScope?: string;
  sessionWeb?: boolean;
  sessionContext?: boolean;
  requireIndividualReview?: boolean;
  webSearch?: boolean;
  requireWebSearch?: boolean;
  providerBilling?: boolean;
  confirmation: string;
  messages: { role: 'system' | 'user' | 'assistant'; content: string }[];
  instructionLabels: string[];
}

export interface AiWorkspaceGenerationAvailability {
  points?: import('./aiPoints').AiPointBalance | null;
  browserSpeech?: boolean;
  cloudSpeech?: boolean;
  enabled: boolean;
  allowedModels: readonly string[];
  remoteRoutes?: readonly (AiServiceTextRoute & { webSearch?: boolean; providerBilling?: boolean; webSearchUnavailable?: 'budget' | 'tariff' })[];
  remoteContext?: boolean;
  remoteHistory?: boolean;
  capabilities?: WorkspaceGenerationCapabilities;
  defaultModel: string | null;
  requestKey: string;
  allowedAgentIds?: readonly AiWorkspaceAgentId[];
}

export const workspaceWebResultSchema = z.strictObject({
  searched: z.boolean(),
  citations: z.array(z.strictObject({
    title: z.string().trim().min(1).max(300),
    url: z.string().max(2048).refine(value => {
      try {
        const link = new URL(value);
        if (link.protocol !== 'https:' || link.username || link.password || /[\s\\]/.test(value)) return false;
        const sensitive = /(?:^|[-_])(?:access_token|token|apikey|api_key|key|authorization|auth|signature|sig|secret|password|credential|session|code)(?:$|[-_])/i;
        return ![...link.searchParams.keys(), ...new URLSearchParams(link.hash.slice(1)).keys()].some(key => sensitive.test(key));
      } catch { return false; }
    }),
    start: z.int().nonnegative().max(24_000),
    end: z.int().positive().max(24_000),
  }).refine(item => item.end > item.start)).max(32),
}).refine(result => result.searched || !result.citations.length);
export type WorkspaceWebResult = z.infer<typeof workspaceWebResultSchema>;

export const aiWorkspaceGenerationEvent = z.discriminatedUnion('type', [
  z.strictObject({ type: z.literal('accepted'), id: z.string(), createdAt: z.int().nonnegative(), model: z.string(), instructions: z.array(z.string()).max(16).optional() }),
  z.strictObject({ type: z.literal('delta'), text: z.string().max(24_000) }),
  z.strictObject({ type: z.literal('complete'), webResult: workspaceWebResultSchema.optional() }),
  z.strictObject({ type: z.literal('interrupted'), message: z.string() }),
]);
export type AiWorkspaceGenerationEvent = z.infer<typeof aiWorkspaceGenerationEvent>;
