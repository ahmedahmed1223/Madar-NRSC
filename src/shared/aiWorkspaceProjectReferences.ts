import { z } from 'zod';
import { ENTITY_ID_PATTERN } from './collections';

export const aiWorkspaceProjectReferenceLimit = 100;
export const aiWorkspaceReferenceNote = z.string().trim().max(1000);
export const aiWorkspaceReferenceId = z.string().regex(/^ai-reference-[a-f0-9]{64}$/);
export const aiWorkspaceReferenceCollection = z.enum(['news', 'stories', 'tasks', 'productionCards', 'media']);

export const aiWorkspaceProjectReferenceSchema = z.strictObject({
  id: aiWorkspaceReferenceId,
  collection: aiWorkspaceReferenceCollection,
  targetId: z.string().regex(ENTITY_ID_PATTERN),
  note: aiWorkspaceReferenceNote,
  addedAt: z.iso.datetime(),
  addedBy: z.string().regex(ENTITY_ID_PATTERN),
});
export type AiWorkspaceProjectReference = z.infer<typeof aiWorkspaceProjectReferenceSchema>;

export const aiWorkspaceProjectReferenceStateSchema = z.strictObject({
  version: z.int().min(0),
  items: z.array(aiWorkspaceProjectReferenceSchema).max(aiWorkspaceProjectReferenceLimit),
});
export type AiWorkspaceProjectReferenceState = z.infer<typeof aiWorkspaceProjectReferenceStateSchema>;

export const aiWorkspaceProjectReferenceViewSchema = z.strictObject({
  id: aiWorkspaceReferenceId,
  collection: aiWorkspaceReferenceCollection,
  note: aiWorkspaceReferenceNote,
  addedAt: z.iso.datetime(),
  available: z.boolean(),
  title: z.string().max(240).optional(),
  path: z.string().max(300).optional(),
});
export type AiWorkspaceProjectReferenceView = z.infer<typeof aiWorkspaceProjectReferenceViewSchema>;

export const aiWorkspaceProjectReferencesViewSchema = z.strictObject({
  version: z.int().min(0),
  items: z.array(aiWorkspaceProjectReferenceViewSchema).max(aiWorkspaceProjectReferenceLimit),
});
export type AiWorkspaceProjectReferencesView = z.infer<typeof aiWorkspaceProjectReferencesViewSchema>;

export const addAiWorkspaceProjectReferenceSchema = z.strictObject({
  version: z.int().min(0),
  collection: aiWorkspaceReferenceCollection,
  targetId: z.string().regex(ENTITY_ID_PATTERN),
  note: aiWorkspaceReferenceNote.default(''),
});

export const updateAiWorkspaceProjectReferenceSchema = z.strictObject({
  version: z.int().min(0),
  note: aiWorkspaceReferenceNote,
});

export const aiWorkspaceProjectReferenceCandidatesQuery = z.strictObject({
  q: z.string().trim().min(2).max(100),
  collection: aiWorkspaceReferenceCollection.optional(),
  limit: z.coerce.number().int().min(1).max(30).default(12),
});

export const aiWorkspaceProjectReferenceCandidateSchema = z.strictObject({
  collection: aiWorkspaceReferenceCollection,
  targetId: z.string().regex(ENTITY_ID_PATTERN),
  title: z.string().min(1).max(240),
  path: z.string().max(300),
  version: z.int().min(0),
});
export type AiWorkspaceProjectReferenceCandidate = z.infer<typeof aiWorkspaceProjectReferenceCandidateSchema>;
