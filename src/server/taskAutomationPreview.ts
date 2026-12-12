import { Router } from 'express';
import { z } from 'zod';
import { simulateTaskAutomation, taskAutomationDraftRuleSchema } from '../shared/automationSimulation';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { moduleAllowed, requireModule } from './moduleAccess';
import type { SyncService } from './sync';

const previewRequest = z.strictObject({
  taskId: z.string().regex(ENTITY_ID_PATTERN),
  rule: taskAutomationDraftRuleSchema,
});

/** Refresh the actor and retain the request's station and department within the preview read transaction. */
export function currentTaskPreviewActor(db: NewsroomDatabase, initial: AuthContext): AuthContext | null {
  const session = db.getSession(initial.sessionId, true);
  if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return null;
  const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId });
  if (!actor || actor.user.stationId !== initial.user.stationId || actor.user.departmentId !== initial.user.departmentId ||
      !actor.can('tasks.create_assign') || !moduleAllowed(actor, 'tasks')) return null;
  return actor;
}

/** Read-only: no dispatch, persistence, execution grant, or caller-supplied actor, fact, or clock. */
export function taskAutomationPreviewRouter(db: NewsroomDatabase, sync: Pick<SyncService, 'collectionReferences'>) {
  const router = Router();
  router.post('/preview', (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, requirePermission('tasks.create_assign'), requireModule('tasks'), (req, res) => {
    const input = previewRequest.safeParse(req.body);
    if (!input.success) {
      res.status(400).json({ success: false, code: 'INVALID_PREVIEW', error: 'بيانات محاكاة قاعدة المهام غير صالحة' });
      return;
    }

    const { taskId, rule } = input.data;
    const result = db.transaction(() => {
      const actor = currentTaskPreviewActor(db, req.auth!);
      if (!actor) return 'FORBIDDEN';
      // Use the same station, department, assignment and trash projection as direct task reads.
      const [row] = sync.collectionReferences(actor, 'tasks', [taskId]) ?? [];
      if (!row?.d || row.deleted) return 'TASK_UNAVAILABLE';
      return simulateTaskAutomation(rule, { kind: rule.event, occurredAt: new Date().toISOString() }, row.d,
        { canSimulateRules: true, canReadTask: true });
    });
    if (result === 'FORBIDDEN') {
      res.status(403).json({ success: false, code: result, error: 'لا تملك صلاحية محاكاة قاعدة المهام' });
      return;
    }
    if (result === 'TASK_UNAVAILABLE') {
      res.status(404).json({ success: false, code: result, error: 'المهمة غير متاحة' });
      return;
    }
    res.json({ success: true, mode: 'preview', result });
  });
  return router;
}
