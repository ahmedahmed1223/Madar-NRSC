import { z } from 'zod';
import { reviewedNoticeRuleSchema, taskAutomationRuleSchema } from './automationSimulation';
import { ENTITY_ID_PATTERN } from './collections';

export const TASK_AUTOMATION_PERMISSION = 'tasks.manage_automation';

// One-off approvals must not consume the existing budget for recurring publications.
export const taskAutomationPublicationLimit = 40;
export const taskAutomationReviewedLimit = 40;

const reviewedTarget = z.strictObject({
  taskId: z.string().regex(ENTITY_ID_PATTERN),
  cursor: z.string().regex(/^[a-f0-9]{64}$/),
  branch: z.enum(['then', 'otherwise']),
});
export type ReviewedTaskTarget = z.infer<typeof reviewedTarget>;

const identity = z.string().regex(ENTITY_ID_PATTERN);
const approvalStamp = z.strictObject({ userId: identity, decidedAt: z.iso.datetime() });
const pendingStage = z.enum(['review', 'final']);
const reviewedPublication = reviewedTarget.extend({
  taskVersion: z.int().positive(),
  // Historical single confirmations remain readable, but cannot authorize a new delivery.
  stage: z.enum(['review', 'final', 'approved', 'rejected']).optional(),
  targetStationId: identity.optional(),
  targetDepartmentId: identity.nullable().optional(),
  reviewer: approvalStamp.optional(),
  finalApprover: approvalStamp.optional(),
  rejectedBy: approvalStamp.optional(),
});

export const taskAutomationInboxItemSchema = z.strictObject({
  publicationId: z.uuid(), ownerId: identity, draftId: z.uuid(), revision: z.int().positive(),
  taskId: identity, targetStationId: identity, branch: reviewedTarget.shape.branch,
  targetDepartmentId: identity.nullable().optional(),
  stage: pendingStage, actions: z.array(z.enum(['assignee_reminder', 'department_escalation'])).min(1).max(3),
  expiresAt: z.iso.datetime(), reviewerId: identity.optional(),
});
export type TaskAutomationInboxItem = z.infer<typeof taskAutomationInboxItemSchema>;

export const taskAutomationPublicationSchema = z.strictObject({
  id: z.uuid(),
  ownerId: z.string().regex(ENTITY_ID_PATTERN),
  stationId: z.string().regex(ENTITY_ID_PATTERN),
  departmentId: z.string().regex(ENTITY_ID_PATTERN).nullable(),
  draftId: z.uuid(),
  revision: z.int().min(1).max(30),
  rule: z.union([taskAutomationRuleSchema, reviewedNoticeRuleSchema]),
  reviewed: reviewedPublication.optional(),
  publishedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  disabledAt: z.iso.datetime().nullable(),
}).refine(value => !!value.reviewed === ('otherwiseActions' in value.rule));
export type TaskAutomationPublication = z.infer<typeof taskAutomationPublicationSchema>;

export const taskAutomationPublicationsSchema = z.array(taskAutomationPublicationSchema)
  .max(taskAutomationPublicationLimit + taskAutomationReviewedLimit)
  .refine(items => {
    const reviewed = items.filter(item => item.reviewed).length;
    return reviewed <= taskAutomationReviewedLimit && items.length - reviewed <= taskAutomationPublicationLimit;
  });

export const taskAutomationControlSchema = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('publish'), requestId: z.uuid(), expectedVersion: z.int().nonnegative(),
    scope: z.string().length(64),
    draftId: z.uuid(), revision: z.int().min(1).max(30), activeHours: z.int().min(1).max(720),
    confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('run-once'), requestId: z.uuid(), expectedVersion: z.int().nonnegative(),
    scope: z.string().length(64), draftId: z.uuid(), revision: z.int().min(1).max(30),
    ...reviewedTarget.shape, confirmed: z.literal(true),
  }),
  z.strictObject({
    action: z.literal('decide'), publicationId: z.uuid(), expectedVersion: z.int().nonnegative(),
    stage: pendingStage, decision: z.enum(['approve', 'reject']), confirmed: z.literal(true),
    scope: z.string().length(64),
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
