import { z } from 'zod';

export const aiWorkspaceMemoryLimit = 40;
export const aiWorkspaceMemoryTitle = z.string().trim().min(1).max(100);
export const aiWorkspaceMemoryText = z.string().trim().min(1).max(1_500);
export const aiWorkspaceMemoryId = z.string().regex(/^ai-memory-[a-f0-9]{64}$/);

export const aiWorkspaceMemoryItemSchema = z.strictObject({
  id: aiWorkspaceMemoryId,
  title: aiWorkspaceMemoryTitle,
  text: aiWorkspaceMemoryText,
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AiWorkspaceMemoryItem = z.infer<typeof aiWorkspaceMemoryItemSchema>;

export const aiWorkspaceMemoryStateSchema = z.strictObject({
  version: z.int().min(0),
  items: z.array(aiWorkspaceMemoryItemSchema).max(aiWorkspaceMemoryLimit),
});
export type AiWorkspaceMemoryState = z.infer<typeof aiWorkspaceMemoryStateSchema>;

export const createAiWorkspaceMemorySchema = z.strictObject({
  version: z.int().min(0),
  requestId: z.uuid(),
  title: aiWorkspaceMemoryTitle,
  text: aiWorkspaceMemoryText,
});

export const updateAiWorkspaceMemorySchema = z.strictObject({
  version: z.int().min(0),
  title: aiWorkspaceMemoryTitle.optional(),
  text: aiWorkspaceMemoryText.optional(),
  enabled: z.boolean().optional(),
}).refine(input => input.title !== undefined || input.text !== undefined || input.enabled !== undefined);
