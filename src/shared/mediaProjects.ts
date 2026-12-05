import { z } from 'zod';
import { ENTITY_ID_PATTERN } from './collections';

export const MAX_MEDIA_PROJECT_CLIPS = 50;
const range = {
  id: z.string().regex(ENTITY_ID_PATTERN),
  startMs: z.number().int().min(0).max(86_400_000),
  endMs: z.number().int().min(1).max(86_400_000),
};
export const mediaProjectClipSchema = z.discriminatedUnion('source', [
  z.object({ ...range, source: z.literal('library'), mediaId: z.string().regex(ENTITY_ID_PATTERN) }).strict(),
  z.object({ ...range, source: z.literal('archive'), mediaId: z.string().regex(/^id:[\w:.-]{1,197}$/),
    label: z.string().trim().min(1).max(300), binding: z.string().regex(/^[a-f0-9]{64}$/) }).strict(),
]).refine(clip => clip.endMs > clip.startMs);
export const mediaProjectInputSchema = z.object({
  title: z.string().trim().min(1).max(200),
  clips: z.array(mediaProjectClipSchema).max(MAX_MEDIA_PROJECT_CLIPS)
    .refine(clips => new Set(clips.map(clip => clip.id)).size === clips.length),
  version: z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1),
}).strict();
export const sharedMediaProjectSchema = z.object({
  id: z.uuid().transform(id => id.toLowerCase()),
  title: z.string().trim().min(1).max(200),
  description: z.string().trim().max(2000).default(''),
}).strict();

export type MediaProjectClip = z.infer<typeof mediaProjectClipSchema>;
export type MediaProjectInput = z.infer<typeof mediaProjectInputSchema>;
export type MediaProject = MediaProjectInput & { id: string; updatedAt: string };
