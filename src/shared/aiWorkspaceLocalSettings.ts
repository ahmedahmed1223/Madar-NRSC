import { z } from 'zod';
import { textRoute } from './aiServicePreferences';

export const workspaceRemotePolicy = z.strictObject({
  routes: z.array(textRoute.refine(route => route.provider !== 'ollama')).max(32)
    .refine(items => new Set(items.map(item => item.provider + ':' + item.model)).size === items.length),
  allowContext: z.boolean(),
});
export type WorkspaceRemotePolicy = z.infer<typeof workspaceRemotePolicy>;

/** Ollama-style exact local aliases only: no URL, hostname, slash, or remote repository namespace. */
export const localWorkspaceModelAlias = z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,119}$/);
export const localWorkspaceModelList = z.array(localWorkspaceModelAlias).max(20)
  .refine(values => new Set(values).size === values.length, 'يجب أن تكون أسماء النماذج فريدة.');

export const localWorkspacePolicySchema = z.strictObject({
  enabled: z.boolean(),
  remote: workspaceRemotePolicy.optional(),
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
