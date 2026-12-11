import { z } from 'zod';
import { ENTITY_ID_PATTERN } from './collections';

export const aiWorkspaceProjectLimit = 100;
export const aiWorkspaceProjectMemberLimit = 30;
export const aiWorkspaceProjectInstructionLimit = 12_000;
export const aiWorkspaceProjectInstructionHistoryLimit = 10;
export const aiWorkspaceProjectId = z.string().regex(/^ai-project-[a-f0-9]{64}$/);
export const aiWorkspaceProjectTitle = z.string().trim().min(1).max(160);
export const aiWorkspaceProjectDescription = z.string().trim().max(2_000);
export const aiWorkspaceProjectScope = z.enum(['PERSONAL', 'SHARED']);
export const aiWorkspaceProjectMemberRole = z.enum(['EDITOR', 'VIEWER']);
export type AiWorkspaceProjectMemberRole = z.infer<typeof aiWorkspaceProjectMemberRole>;
export const aiWorkspaceProjectMemberSchema = z.strictObject({
  userId: z.string().regex(ENTITY_ID_PATTERN),
  role: aiWorkspaceProjectMemberRole,
  addedAt: z.iso.datetime(),
});

export const aiWorkspaceProjectSchema = z.strictObject({
  id: aiWorkspaceProjectId,
  title: aiWorkspaceProjectTitle,
  description: aiWorkspaceProjectDescription,
  scope: aiWorkspaceProjectScope,
  ownerId: z.string().regex(ENTITY_ID_PATTERN),
  stationId: z.string().regex(ENTITY_ID_PATTERN).optional(),
  programId: z.string().regex(ENTITY_ID_PATTERN).optional(),
  episodeId: z.string().regex(ENTITY_ID_PATTERN).optional(),
  parentProjectId: aiWorkspaceProjectId.optional(),
  members: z.array(aiWorkspaceProjectMemberSchema).max(aiWorkspaceProjectMemberLimit),
  version: z.int().positive(),
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
});
export type AiWorkspaceProject = z.infer<typeof aiWorkspaceProjectSchema>;

export const createAiWorkspaceProjectSchema = z.strictObject({
  requestId: z.uuid(),
  title: aiWorkspaceProjectTitle,
  description: aiWorkspaceProjectDescription.default(''),
  scope: aiWorkspaceProjectScope,
  programId: z.string().regex(ENTITY_ID_PATTERN).optional(),
  episodeId: z.string().regex(ENTITY_ID_PATTERN).optional(),
  parentProjectId: aiWorkspaceProjectId.optional(),
});

export const updateAiWorkspaceProjectSchema = z.strictObject({
  version: z.int().positive(),
  title: aiWorkspaceProjectTitle.optional(),
  description: aiWorkspaceProjectDescription.optional(),
  parentProjectId: aiWorkspaceProjectId.nullable().optional(),
}).refine(value => value.title !== undefined || value.description !== undefined || value.parentProjectId !== undefined);

export const updateAiWorkspaceProjectMembersSchema = z.strictObject({
  version: z.int().positive(),
  members: z.array(z.strictObject({
    userId: z.string().regex(ENTITY_ID_PATTERN),
    role: aiWorkspaceProjectMemberRole,
  })).max(aiWorkspaceProjectMemberLimit),
}).refine(value => new Set(value.members.map(member => member.userId)).size === value.members.length);

export const aiWorkspaceProjectInstructionText = z.string().max(aiWorkspaceProjectInstructionLimit);
export const aiWorkspaceProjectInstructionsSchema = z.strictObject({
  version: z.int().nonnegative(),
  text: aiWorkspaceProjectInstructionText,
});
export const aiWorkspaceProjectInstructionVersionSchema = z.strictObject({
  version: z.int().positive(),
  text: aiWorkspaceProjectInstructionText,
  updatedAt: z.iso.datetime(),
  updatedBy: z.string().regex(ENTITY_ID_PATTERN),
});
export const aiWorkspaceProjectInstructionStateSchema = z.strictObject({
  version: z.int().nonnegative(),
  versions: z.array(aiWorkspaceProjectInstructionVersionSchema).max(aiWorkspaceProjectInstructionHistoryLimit),
});
export type AiWorkspaceProjectInstructionVersion = z.infer<typeof aiWorkspaceProjectInstructionVersionSchema>;

export const previewAiWorkspaceProjectInstructionsSchema = z.strictObject({
  version: z.int().positive().optional(),
  text: aiWorkspaceProjectInstructionText.optional(),
}).refine(value => (value.version !== undefined) !== (value.text !== undefined));
