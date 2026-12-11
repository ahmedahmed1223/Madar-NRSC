import type { StudioAgentRole } from '../../src/server/aiStudio/runPolicy';
import { expect, it } from 'vitest';
import {
  aiWorkspaceAgentIdSchema, aiWorkspaceAgentProfileSchema, aiWorkspaceAgentProfiles,
  getAiWorkspaceAgentProfile, type AiWorkspaceAgentProfile,
} from '../../src/shared/aiWorkspaceAgents';

const studioRoles: readonly StudioAgentRole[] = aiWorkspaceAgentProfiles.map(profile => profile.role);

it('provides a strict, static, unique specialist catalog compatible with studio roles', () => {
  expect(studioRoles).toHaveLength(7);
  expect(aiWorkspaceAgentProfiles).toHaveLength(7);
  expect(new Set(aiWorkspaceAgentProfiles.map(profile => profile.id)).size).toBe(7);
  expect(aiWorkspaceAgentIdSchema.safeParse('researcher').success).toBe(true);
  expect(aiWorkspaceAgentIdSchema.safeParse('Researcher').success).toBe(false);
  expect(aiWorkspaceAgentIdSchema.safeParse('custom').success).toBe(false);
  expect(aiWorkspaceAgentProfiles.every(profile => profile.instruction.trim() && profile.starterPrompts.length > 0 && profile.domains.length > 0 && profile.permissionHints.length > 0)).toBe(true);
  expect(getAiWorkspaceAgentProfile('supervisor-reports')?.role).toBe('Supervisor');
  expect(aiWorkspaceAgentProfileSchema.safeParse({ ...aiWorkspaceAgentProfiles[0], profileId: 'researcher' }).success).toBe(false);
});

it('keeps the exported catalog readonly at the type boundary', () => {
  const profiles: readonly AiWorkspaceAgentProfile[] = aiWorkspaceAgentProfiles;
  expect(profiles[0]?.label).toBe('الباحث');
});
