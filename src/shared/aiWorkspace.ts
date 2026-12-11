import { z } from 'zod';

export const aiWorkspaceThreadLimit = 100;
export const aiWorkspaceDefaultThreadTitle = 'محادثة جديدة';
export const aiWorkspaceThreadId = z.string().regex(/^ai-thread-[a-f0-9]{64}$/);
export const aiWorkspaceThreadTitle = z.string().trim().min(1).max(160);
export const aiWorkspaceThreadState = z.enum(['active', 'archived']);
export const aiWorkspaceDraftSchema = z.strictObject({ version: z.int().min(0), text: z.string().max(12_000) });
export type AiWorkspaceDraft = z.infer<typeof aiWorkspaceDraftSchema>;

export const aiWorkspaceThreadSchema = z.strictObject({
  id: aiWorkspaceThreadId,
  title: aiWorkspaceThreadTitle,
  state: aiWorkspaceThreadState,
  version: z.int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  forkedFrom: z.strictObject({ threadId: aiWorkspaceThreadId, turnId: z.string().regex(/^ai-turn-[a-f0-9]{64}$/) }).optional(),
});
export type AiWorkspaceThread = z.infer<typeof aiWorkspaceThreadSchema>;

export const createAiWorkspaceThreadSchema = z.strictObject({
  requestId: z.uuid(),
  title: aiWorkspaceThreadTitle.default(aiWorkspaceDefaultThreadTitle),
});

export const forkAiWorkspaceThreadSchema = z.strictObject({
  requestId: z.uuid(),
  turnId: z.string().regex(/^ai-turn-[a-f0-9]{64}$/),
});

export const updateAiWorkspaceThreadSchema = z.strictObject({
  version: z.int().positive(),
  title: aiWorkspaceThreadTitle.optional(),
  state: aiWorkspaceThreadState.optional(),
}).refine(input => input.title !== undefined || input.state !== undefined);
