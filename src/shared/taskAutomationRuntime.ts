import { z } from 'zod';
import { taskAutomationRuleSchema } from './automationSimulation';
import { ENTITY_ID_PATTERN } from './collections';

export const TASK_AUTOMATION_PERMISSION = 'tasks.manage_automation';

export const taskAutomationPublicationSchema = z.strictObject({
  id: z.uuid(),
  ownerId: z.string().regex(ENTITY_ID_PATTERN),
  stationId: z.string().regex(ENTITY_ID_PATTERN),
  departmentId: z.string().regex(ENTITY_ID_PATTERN).nullable(),
  draftId: z.uuid(),
  revision: z.int().min(1).max(30),
  rule: taskAutomationRuleSchema,
  publishedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  disabledAt: z.iso.datetime().nullable(),
});
export type TaskAutomationPublication = z.infer<typeof taskAutomationPublicationSchema>;

export const taskAutomationControlSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('publish'), requestId: z.uuid(), expectedVersion: z.int().nonnegative(),
    scope: z.string().length(64),
    draftId: z.uuid(), revision: z.int().min(1).max(30), activeHours: z.int().min(1).max(720),
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('disable'), publicationId: z.uuid(), expectedVersion: z.int().nonnegative(), confirmed: z.literal(true),
    scope: z.string().length(64),
  }),
]);

export const taskAutomationExecutionResult = z.enum([
  'completed', 'already-delivered', 'disabled', 'outdated-task', 'rule-not-matched', 'recipient-unavailable', 'retry-limit',
]);
export type TaskAutomationExecutionResult = z.infer<typeof taskAutomationExecutionResult>;
