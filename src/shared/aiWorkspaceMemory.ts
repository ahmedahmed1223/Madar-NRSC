import { z } from 'zod';

export const aiWorkspaceMemoryLimit = 40;
export const aiWorkspaceMemoryTitle = z.string().trim().min(1).max(100);
export const aiWorkspaceMemoryText = z.string().trim().min(1).max(1_500);
export const aiWorkspaceMemoryId = z.string().regex(/^ai-memory-[a-f0-9]{64}$/);
export const copilotInstructionLimit = 800;
export const copilotTemplateModes = {
  TV_REWRITE: 'الصياغة التلفزيونية',
  PROMPTER_POLISH: 'تشكيل للتلقين',
  HEADLINES: 'توليد العناوين والشارات',
  ANCHOR_LEAD: 'مقدمة المذيع',
  PROOFREAD: 'التدقيق الأسلوبي',
} as const;
export type CopilotTemplateMode = keyof typeof copilotTemplateModes;
const copilotMode = z.enum(Object.keys(copilotTemplateModes) as CopilotTemplateMode[]).optional();
function validCopilotTemplate(item: { copilotMode?: CopilotTemplateMode; template?: true; text: string }) {
  return !item.copilotMode || (item.template === true && item.text.length <= copilotInstructionLimit);
}

/**
 * Recognize only a bounded, single-line, explicitly phrased Arabic preference.
 * This creates a review suggestion; callers must ask the user before saving it.
 */
export function workspacePreferenceSuggestion(text: string): { title: string; text: string } | undefined {
  if (typeof text !== 'string' || text.length > 220 || /[\r\n\u2028\u2029]/u.test(text)) return undefined;
  const line = text.normalize('NFC').trim().replace(/\s+/gu, ' ');
  const remember = /^(?:تذكّر|تذكر)\s+أنني\s+أفضل\s+(.+)$/u.exec(line);
  const stated = /^تفضيلي\s*[:：]\s*(.+)$/u.exec(line);
  const detail = (remember?.[1] ?? stated?.[1])?.trim();
  if (!detail || detail.length > 180) return undefined;
  return remember
    ? { title: 'تفضيل أسلوب الرد', text: 'أفضل ' + detail }
    : { title: 'تفضيل شخصي', text: detail };
}

export const aiWorkspaceMemoryItemSchema = z.strictObject({
  id: aiWorkspaceMemoryId,
  template: z.literal(true).optional(),
  copilotMode,
  title: aiWorkspaceMemoryTitle,
  text: aiWorkspaceMemoryText,
  enabled: z.boolean(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
}).refine(validCopilotTemplate);
export type AiWorkspaceMemoryItem = z.infer<typeof aiWorkspaceMemoryItemSchema>;

export const aiWorkspaceMemoryStateSchema = z.strictObject({
  version: z.int().min(0),
  items: z.array(aiWorkspaceMemoryItemSchema).max(aiWorkspaceMemoryLimit),
});
export type AiWorkspaceMemoryState = z.infer<typeof aiWorkspaceMemoryStateSchema>;

export const createAiWorkspaceMemorySchema = z.strictObject({
  version: z.int().min(0),
  requestId: z.uuid(),
  template: z.literal(true).optional(),
  copilotMode,
  title: aiWorkspaceMemoryTitle,
  text: aiWorkspaceMemoryText,
}).refine(validCopilotTemplate);

export const updateAiWorkspaceMemorySchema = z.strictObject({
  version: z.int().min(0),
  title: aiWorkspaceMemoryTitle.optional(),
  text: aiWorkspaceMemoryText.optional(),
  enabled: z.boolean().optional(),
}).refine(input => input.title !== undefined || input.text !== undefined || input.enabled !== undefined);
