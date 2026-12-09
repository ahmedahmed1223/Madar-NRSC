import { sameTaskRuleDraftScope, taskRuleDraftScopeHeader, taskRuleDraftScopeSchema, type TaskRuleDraftScope } from '../shared/taskRuleDraftScope';
import { ApiError, apiFetch } from './http';

export const taskRuleDraftEndpoint = '/api/v1/task-rule-drafts';

export function ruleDraftHeaders(scope: TaskRuleDraftScope) {
  return { [taskRuleDraftScopeHeader]: encodeURIComponent(JSON.stringify(scope)) };
}

export function requireRuleDraftScope(value: unknown, expected: Pick<TaskRuleDraftScope, 'dbId' | 'userId' | 'stationId'>,
  prior?: TaskRuleDraftScope) {
  const scope = taskRuleDraftScopeSchema.safeParse(value);
  if (!scope.success || scope.data.dbId !== expected.dbId || scope.data.userId !== expected.userId ||
    scope.data.stationId !== expected.stationId || (prior && !sameTaskRuleDraftScope(scope.data, prior))) {
    throw new ApiError(409, 'تغيّر نطاق مساحة العمل.', 'DRAFT_SCOPE_CHANGED');
  }
  return scope.data;
}

/** Do not display a successful delayed mutation response from a workspace the tab has since left. */
export async function confirmRuleDraftScope(scope: TaskRuleDraftScope, signal: AbortSignal) {
  const reply = await apiFetch<{ scope: unknown }>(taskRuleDraftEndpoint + '/scope', {
    signal, cache: 'no-store', headers: ruleDraftHeaders(scope),
  });
  requireRuleDraftScope(reply.scope, scope, scope);
}
