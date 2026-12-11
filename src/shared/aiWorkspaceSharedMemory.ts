import { z } from 'zod';
import { ENTITY_ID_PATTERN } from './collections';

export const aiWorkspaceSharedMemoryScope = z.enum(['institution', 'station', 'department']);
export type AiWorkspaceSharedMemoryScope = z.infer<typeof aiWorkspaceSharedMemoryScope>;
export const aiWorkspaceSharedMemoryLimit = 30;
export const aiWorkspaceSharedMemoryKey = z.string().trim().min(1).max(80);
export const aiWorkspaceSharedMemoryText = z.string().trim().min(1).max(1000);
export const aiWorkspaceSharedMemoryItemId = z.string().regex(/^ai-shared-memory-[a-f0-9]{64}$/);

export const aiWorkspaceSharedMemoryItemSchema = z.strictObject({
  id: aiWorkspaceSharedMemoryItemId,
  key: aiWorkspaceSharedMemoryKey,
  text: aiWorkspaceSharedMemoryText,
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  updatedBy: z.string().regex(ENTITY_ID_PATTERN),
});
export type AiWorkspaceSharedMemoryItem = z.infer<typeof aiWorkspaceSharedMemoryItemSchema>;

export const aiWorkspaceSharedMemoryStateSchema = z.strictObject({
  version: z.int().min(0),
  items: z.array(aiWorkspaceSharedMemoryItemSchema).max(aiWorkspaceSharedMemoryLimit),
});
export type AiWorkspaceSharedMemoryState = z.infer<typeof aiWorkspaceSharedMemoryStateSchema>;

export const aiWorkspaceSharedMemoryScopeViewSchema = z.strictObject({
  kind: aiWorkspaceSharedMemoryScope,
  label: z.string().min(1).max(120),
  version: z.int().min(0),
  canEdit: z.boolean(),
  items: z.array(aiWorkspaceSharedMemoryItemSchema).max(aiWorkspaceSharedMemoryLimit),
});
export type AiWorkspaceSharedMemoryScopeView = z.infer<typeof aiWorkspaceSharedMemoryScopeViewSchema>;

export const aiWorkspaceSharedMemoryResponseSchema = z.strictObject({
  scopes: z.array(aiWorkspaceSharedMemoryScopeViewSchema).max(3),
});
export type AiWorkspaceSharedMemoryResponse = z.infer<typeof aiWorkspaceSharedMemoryResponseSchema>;

export const createAiWorkspaceSharedMemorySchema = z.strictObject({
  version: z.int().min(0),
  key: aiWorkspaceSharedMemoryKey,
  text: aiWorkspaceSharedMemoryText,
});

export const updateAiWorkspaceSharedMemorySchema = z.strictObject({
  version: z.int().min(0),
  key: aiWorkspaceSharedMemoryKey.optional(),
  text: aiWorkspaceSharedMemoryText.optional(),
  enabled: z.boolean().optional(),
}).refine(value => value.key !== undefined || value.text !== undefined || value.enabled !== undefined);

export const deleteAiWorkspaceSharedMemorySchema = z.strictObject({ version: z.int().min(0) });
