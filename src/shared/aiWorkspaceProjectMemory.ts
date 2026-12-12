import { z } from 'zod';
import {
  aiWorkspaceSharedMemoryItemSchema, aiWorkspaceSharedMemoryLimit,
  aiWorkspaceSharedMemoryStateSchema, createAiWorkspaceSharedMemorySchema,
  deleteAiWorkspaceSharedMemorySchema, updateAiWorkspaceSharedMemorySchema,
} from './aiWorkspaceSharedMemory';

export const aiWorkspaceProjectMemoryScopeViewSchema = z.strictObject({
  kind: z.literal('project'),
  label: z.string().min(1).max(160),
  version: z.int().min(0),
  canEdit: z.boolean(),
  items: z.array(aiWorkspaceSharedMemoryItemSchema).max(aiWorkspaceSharedMemoryLimit),
});
export type AiWorkspaceProjectMemoryScopeView = z.infer<typeof aiWorkspaceProjectMemoryScopeViewSchema>;

export const aiWorkspaceProjectMemoryResponseSchema = z.strictObject({
  scopes: z.array(aiWorkspaceProjectMemoryScopeViewSchema).length(1),
});
export type AiWorkspaceProjectMemoryResponse = z.infer<typeof aiWorkspaceProjectMemoryResponseSchema>;

export const aiWorkspaceProjectMemoryStateSchema = aiWorkspaceSharedMemoryStateSchema;
export type AiWorkspaceProjectMemoryState = z.infer<typeof aiWorkspaceProjectMemoryStateSchema>;
export const aiWorkspaceProjectMemoryItemSchema = aiWorkspaceSharedMemoryItemSchema;
export type AiWorkspaceProjectMemoryItem = z.infer<typeof aiWorkspaceProjectMemoryItemSchema>;

export const createAiWorkspaceProjectMemorySchema = createAiWorkspaceSharedMemorySchema;
export const updateAiWorkspaceProjectMemorySchema = updateAiWorkspaceSharedMemorySchema;
export const deleteAiWorkspaceProjectMemorySchema = deleteAiWorkspaceSharedMemorySchema;
