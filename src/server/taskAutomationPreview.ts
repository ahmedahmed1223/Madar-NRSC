import { Router } from 'express';
import { z } from 'zod';
import { simulateTaskAutomation, taskAutomationRuleSchema } from '../shared/automationSimulation';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { requirePermission } from './auth';
import { requireModule } from './moduleAccess';
import type { SyncService } from './sync';

const previewRequest = z.strictObject({
  taskId: z.string().regex(ENTITY_ID_PATTERN),
  rule: taskAutomationRuleSchema,
});

/** Read-only: no dispatch, persistence, execution grant, or caller-supplied actor, fact, or clock. */
export function taskAutomationPreviewRouter(sync: Pick<SyncService, 'collectionReferences'>) {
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
    // Use the same station, department, assignment and trash projection as direct task reads.
    const [row] = sync.collectionReferences(req.auth!, 'tasks', [taskId]) ?? [];
    if (!row?.d || row.deleted) {
      res.status(404).json({ success: false, code: 'TASK_UNAVAILABLE', error: 'المهمة غير متاحة' });
      return;
    }

    const result = simulateTaskAutomation(rule, { kind: rule.event, occurredAt: new Date().toISOString() }, row.d,
      { canSimulateRules: true, canReadTask: true });
    res.json({ success: true, mode: 'preview', result });
  });
  return router;
}
