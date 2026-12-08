import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { simulateTaskAutomation } from '../shared/automationSimulation';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { requirePermission } from './auth';
import type { NewsroomDatabase } from './db';
import { requireModule } from './moduleAccess';
import type { SyncService } from './sync';
import {
  appendTaskRuleVersion, publicTaskRuleVersion, readTaskRuleDrafts, restoreTaskRuleDraft, saveTaskRuleDraft, taskRuleDraftRevision,
} from './taskAutomationDrafts';

const draftIdSchema = z.uuid();
const preview = z.strictObject({
  taskId: z.string().regex(ENTITY_ID_PATTERN),
  revision: taskRuleDraftRevision,
});
const errors = {
  INVALID_DRAFT: { status: 400, error: 'بيانات مسودة القاعدة غير صالحة' },
  DRAFT_UNAVAILABLE: { status: 404, error: 'المسودة أو الإصدار غير متاح' },
  TASK_UNAVAILABLE: { status: 404, error: 'المهمة غير متاحة' },
  DRAFT_CHANGED: { status: 409, error: 'تغيّر إصدار المسودة. افتح أحدث إصدار وأعد المحاولة.' },
  REQUEST_REUSED: { status: 409, error: 'استُخدم معرّف الطلب لمحتوى مختلف' },
  DRAFT_LIMIT: { status: 409, error: 'وصلت إلى الحد الأقصى للمسودات أو إصدارات المسودة' },
  FORBIDDEN: { status: 403, error: 'لا تملك صلاحية الوصول إلى مسودات قواعد المهام' },
} as const;
const base = { success: true, executionEnabled: false } as const;
const fail = (res: Response, code: keyof typeof errors) => {
  const { status, error } = errors[code];
  res.status(status).json({ success: false, code, error });
};

export function taskAutomationDraftsRouter(db: NewsroomDatabase, sync: Pick<SyncService, 'collectionReferences'>) {
  const router = Router();
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, requirePermission('tasks.create_assign'), requireModule('tasks'));

  router.get('/', (req, res) => {
    const items = readTaskRuleDrafts(db, req.auth!).map(({ id, versions }) => {
      const tip = versions[versions.length - 1];
      return { draftId: id, revision: tip.revision, event: tip.rule.event, updatedAt: tip.createdAt };
    });
    res.json({ ...base, items });
  });

  router.get('/:draftId', (req, res) => {
    const id = draftIdSchema.safeParse(req.params.draftId);
    const draft = id.success && readTaskRuleDrafts(db, req.auth!).find(value => value.id === id.data);
    if (!draft) return fail(res, 'DRAFT_UNAVAILABLE');
    res.json({ ...base, draftId: draft.id, versions: draft.versions.map(publicTaskRuleVersion) });
  });

  const mutate = (operation: 'save' | 'restore'): RequestHandler => (req, res) => {
    const id = draftIdSchema.safeParse(req.params.draftId);
    const parsed = operation === 'save' ? saveTaskRuleDraft.safeParse(req.body) : restoreTaskRuleDraft.safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 'INVALID_DRAFT');
    const command = 'rule' in parsed.data
      ? { ...parsed.data, operation: 'save' as const }
      : { ...parsed.data, operation: 'restore' as const };
    const outcome = appendTaskRuleVersion(db, req.auth!, id.data, command);
    if (outcome.code) return fail(res, outcome.code);
    res.json({ ...base, draftId: id.data, version: outcome.version });
  };
  router.post('/:draftId/versions', mutate('save'));
  router.post('/:draftId/restore', mutate('restore'));

  router.post('/:draftId/preview', (req, res) => {
    const id = draftIdSchema.safeParse(req.params.draftId);
    const input = preview.safeParse(req.body);
    if (!id.success || !input.success) return fail(res, 'INVALID_DRAFT');
    const { revision, taskId } = input.data;
    const version = readTaskRuleDrafts(db, req.auth!)
      .find(value => value.id === id.data)?.versions.find(value => value.revision === revision);
    if (!version) return fail(res, 'DRAFT_UNAVAILABLE');
    const [task] = sync.collectionReferences(req.auth!, 'tasks', [taskId]) ?? [];
    if (!task?.d || task.deleted) return fail(res, 'TASK_UNAVAILABLE');
    const result = simulateTaskAutomation(version.rule,
      { kind: version.rule.event, occurredAt: new Date().toISOString() }, task.d,
      { canSimulateRules: true, canReadTask: true });
    res.json({ ...base, mode: 'preview', draftId: id.data, revision, taskId, taskVersion: task.v, result });
  });
  return router;
}
