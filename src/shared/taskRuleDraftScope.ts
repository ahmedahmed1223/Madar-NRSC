import { z } from 'zod';

export const taskRuleDraftScopeHeader = 'X-NRCS-Rule-Draft-Scope';
export const taskRuleDraftScopeSchema = z.strictObject({
  dbId: z.string().min(1).max(160),
  userId: z.string().min(1).max(200),
  stationId: z.string().max(200).nullable(),
  workspaceEpoch: z.string().min(1).max(100),
});
export type TaskRuleDraftScope = z.infer<typeof taskRuleDraftScopeSchema>;

export function sameTaskRuleDraftScope(a: TaskRuleDraftScope | undefined, b: TaskRuleDraftScope): boolean {
  return a?.dbId === b.dbId && a.userId === b.userId &&
    a.stationId === b.stationId && a.workspaceEpoch === b.workspaceEpoch;
}
