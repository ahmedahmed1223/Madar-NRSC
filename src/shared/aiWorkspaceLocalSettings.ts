import { z } from 'zod';
import { textRoute } from './aiServicePreferences';

export const workspaceGenerationCapabilities = z.strictObject({
  history: z.boolean(),
  personalMemory: z.boolean(),
  sharedMemory: z.boolean(),
  projectMemory: z.boolean(),
  evidence: z.boolean(),
  agents: z.boolean(),
  editorialInstructions: z.boolean(),
  // Missing on earlier policies means enabled. Preserve their serialized shape on reads.
  temporaryChat: z.boolean().optional(),
  regeneration: z.boolean().optional(),
  branching: z.boolean().optional(),
  formattedAnswers: z.boolean().optional(),
});
export type WorkspaceGenerationCapabilities = z.infer<typeof workspaceGenerationCapabilities>;

// Existing policies retain their behaviour. External context still requires allowContext and review.
export const defaultWorkspaceCapabilities: WorkspaceGenerationCapabilities = Object.freeze({
  history: true, personalMemory: true, sharedMemory: true, projectMemory: true,
  evidence: true, agents: true, editorialInstructions: true,
});

export const workspaceRemotePolicy = z.strictObject({
  routes: z.array(textRoute.refine(route => route.provider !== 'ollama')).max(32)
    .refine(items => new Set(items.map(item => item.provider + ':' + item.model)).size === items.length),
  allowContext: z.boolean(),
  // Permit reviewed turns without granting access to organisational context.
  allowHistoryOnly: z.boolean().optional(),
  allowSessionApproval: z.boolean().optional(),
  webSearchModels: z.array(z.string().min(1).max(120)).max(32).optional(),
  webBlockedStations: z.array(z.string().min(1).max(160)).max(500).optional(),
}).refine(({ routes, webSearchModels: models }) => !models ||
  (new Set(models).size === models.length && models.every(id => routes.some(r => r.provider === 'openai' && r.model === id))),
  'اختر بحث الويب لنموذج OpenAI متاح في المحادثة.');
export type WorkspaceRemotePolicy = z.infer<typeof workspaceRemotePolicy>;

/** Ollama-style exact local aliases only: no URL, hostname, slash, or remote repository namespace. */
export const localWorkspaceModelAlias = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/);
export const localWorkspaceModelList = z.array(localWorkspaceModelAlias).max(20)
  .refine(values => new Set(values).size === values.length, 'يجب أن تكون أسماء النماذج فريدة.');

export const localWorkspacePolicySchema = z.strictObject({
  enabled: z.boolean(),
  remote: workspaceRemotePolicy.optional(),
  capabilities: workspaceGenerationCapabilities.optional(),
  allowedModels: localWorkspaceModelList,
  defaultModel: localWorkspaceModelAlias.nullable(),
}).refine(value => value.defaultModel === null || value.allowedModels.includes(value.defaultModel), {
  message: 'يجب أن يكون النموذج الافتراضي ضمن قائمة النماذج المحلية المسموح بها.',
  path: ['defaultModel'],
});
export type LocalWorkspacePolicyValues = z.infer<typeof localWorkspacePolicySchema>;

export const localWorkspacePolicyUpdateSchema = z.strictObject({
  expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
  values: localWorkspacePolicySchema,
});

export const defaultLocalWorkspacePolicy: LocalWorkspacePolicyValues = {
  enabled: false,
  allowedModels: [],
  defaultModel: null,
};
