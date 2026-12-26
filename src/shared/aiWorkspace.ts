import { z } from 'zod';

export const aiWorkspaceThreadLimit = 100;
export const aiWorkspaceDefaultThreadTitle = 'محادثة جديدة';
export function isDefaultWorkspaceThreadTitle(title: string) {
  return title === aiWorkspaceDefaultThreadTitle || title === 'جلسة جديدة';
}
export const aiWorkspaceThreadId = z.string().regex(/^ai-thread-[a-f0-9]{64}$/);
export const aiWorkspaceThreadTitle = z.string().trim().min(1).max(160);
export const aiWorkspaceThreadState = z.enum(['active', 'archived']);
export const aiWorkspaceDraftSchema = z.strictObject({ version: z.int().min(0), text: z.string().max(12_000) });
export type AiWorkspaceDraft = z.infer<typeof aiWorkspaceDraftSchema>;

export const aiWorkspaceThreadSchema = z.strictObject({
  supervised: z.literal(true).optional(),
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
  supervisionAcknowledged: z.literal('notice-v1').optional(),
  requestId: z.uuid(),
  title: aiWorkspaceThreadTitle.default(aiWorkspaceDefaultThreadTitle),
});

export const supervisionNotice = 'يستطيع مدير النظام في محطتك وقسمك قراءة رسائلك والردود في هذه المحادثة بعد تسجيل سبب الاطلاع. لا يشمل ذلك المسودات غير المرسلة أو المحادثات المؤقتة.';
export const oversightReasons = {
  quality: 'مراجعة جودة الردود',
  incident: 'التحقق من بلاغ موثّق',
  compliance: 'التحقق من الالتزام بالسياسة التحريرية',
};
export type OversightThread = { id: string; ownerId: string; name: string; updatedAt: string };
export type OversightRead = { threads?: OversightThread[]; next?: string; turns?: { input: string; output: string; createdAt: number }[] };

export const forkAiWorkspaceThreadSchema = z.strictObject({
  requestId: z.uuid(),
  turnId: z.string().regex(/^ai-turn-[a-f0-9]{64}$/),
});

export const updateAiWorkspaceThreadSchema = z.strictObject({
  version: z.int().positive(),
  title: aiWorkspaceThreadTitle.optional(),
  state: aiWorkspaceThreadState.optional(),
}).refine(input => input.title !== undefined || input.state !== undefined);
