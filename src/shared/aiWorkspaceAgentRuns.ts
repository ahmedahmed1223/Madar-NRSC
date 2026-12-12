import { z } from 'zod';
import { aiWorkspaceAgentIdSchema, getAiWorkspaceAgentProfile } from './aiWorkspaceAgents';

export const agentPlan = z.strictObject({
  id: z.uuid(),
  task: z.string().trim().min(1).max(320),
  agents: z.array(aiWorkspaceAgentIdSchema).min(1).max(7).refine(ids => new Set(ids).size === ids.length),
  suggestions: z.boolean(),
  attemptLimit: z.int().min(1).max(3),
});
const stageText = z.string().trim().min(1).max(2400);
const revision = z.int().positive();

export const agentRunCommand = z.union([
  z.strictObject({ revision, action: z.literal('submit'), text: stageText }),
  z.strictObject({ revision, action: z.enum(['confirm', 'pause', 'resume', 'approve', 'retry', 'cancel']) }),
]);

export const agentRun = agentPlan.extend({
  revision,
  phase: z.enum(['plan', 'active', 'review', 'done', 'cancelled']),
  paused: z.boolean(),
  index: z.int().min(0).max(7),
  updatedAt: z.int().nonnegative(),
  confirmedAt: z.int().nonnegative().optional(),
  attempts: z.array(z.strictObject({
    agent: aiWorkspaceAgentIdSchema, text: stageText,
    status: z.enum(['submitted', 'approved', 'returned']),
    submittedAt: z.int().nonnegative(),
    reviewedAt: z.int().nonnegative().optional(),
  })).max(21),
});

export type AgentPlan = z.infer<typeof agentPlan>;
export type AgentRun = z.infer<typeof agentRun>;
export type AgentRunCommand = z.infer<typeof agentRunCommand>;

export function stageSuggestion(run: AgentRun) {
  if (!run.suggestions || run.paused || run.phase !== 'active') return;
  const agent = run.agents[run.index];
  if (!agent) return;
  const used = run.attempts.filter(attempt => attempt.agent === agent).length;
  if (used >= run.attemptLimit) return;
  const profile = getAiWorkspaceAgentProfile(agent);
  return profile?.starterPrompts[used % profile.starterPrompts.length];
}
