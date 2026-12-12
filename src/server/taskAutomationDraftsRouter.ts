import { randomUUID } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { simulateTaskAutomation, taskAutomationRuleSchema } from '../shared/automationSimulation';
import { rehearseRule, rehearsalStep } from './taskRuleRehearsal';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { requirePermission, type AuthContext } from './auth';
import { sameTaskRuleDraftScope, taskRuleDraftScopeHeader, taskRuleDraftScopeSchema, type TaskRuleDraftScope } from '../shared/taskRuleDraftScope';
import type { NewsroomDatabase } from './db';
import { requireModule } from './moduleAccess';
import type { SyncService } from './sync';
import { currentTaskPreviewActor } from './taskAutomationPreview';
import {
  appendTaskRuleVersion, publicTaskRuleVersion, readTaskRuleDrafts, restoreTaskRuleDraft, saveTaskRuleDraft, taskRuleDraftRevision,
} from './taskAutomationDrafts';

const draftIdSchema = z.uuid();
const preview = z.strictObject({
  taskId: z.string().regex(ENTITY_ID_PATTERN),
  revision: taskRuleDraftRevision,
});
const decision = preview.extend(rehearsalStep.shape);
const errors = {
  REHEARSAL_CHANGED: { status: 409, error: 'تغيّرت الخطوة أو المهمة أو المسودة. أعد المعاينة قبل المتابعة.' },
  INVALID_DRAFT: { status: 400, error: 'بيانات مسودة القاعدة غير صالحة' },
  DRAFT_UNAVAILABLE: { status: 404, error: 'المسودة أو الإصدار غير متاح' },
  TASK_UNAVAILABLE: { status: 404, error: 'المهمة غير متاحة' },
  DRAFT_CHANGED: { status: 409, error: 'تغيّر إصدار المسودة. افتح أحدث إصدار وأعد المحاولة.' },
  DRAFT_SCOPE_CHANGED: { status: 409, error: 'تغيّر نطاق مساحة العمل. أعد فتح المسودات ثم راجع النسخة مجددًا.' },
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
  // Literal backup copies can contain the same dbId and draft revisions. A fresh
  // server instance, or a restore resetting the active database floor, invalidates prior consent.
  const routerEpoch = randomUUID();
  const currentScope = (auth: AuthContext): TaskRuleDraftScope => ({
    dbId: db.dbId, userId: auth.user.id, stationId: auth.user.stationId ?? null,
    workspaceEpoch: routerEpoch + ':' + db.tombstoneFloor(),
  });
  const expectedScope = (raw: string | undefined): TaskRuleDraftScope | undefined | false => {
    if (raw === undefined) return undefined; // Legacy clients remain supported.
    if (raw.length > 4_096) return false;
    try {
      const parsed = taskRuleDraftScopeSchema.safeParse(JSON.parse(decodeURIComponent(raw)));
      return parsed.success ? parsed.data : false;
    } catch { return false; }
  };
  router.use((_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    next();
  }, requirePermission('tasks.create_assign'), requireModule('tasks'));
  router.use((req, res, next) => {
    const expected = expectedScope(req.get(taskRuleDraftScopeHeader));
    if (expected === false) return fail(res, 'INVALID_DRAFT');
    if (expected && !sameTaskRuleDraftScope(expected, currentScope(req.auth!))) return fail(res, 'DRAFT_SCOPE_CHANGED');
    next();
  });

  router.get('/', (req, res) => {
    const items = readTaskRuleDrafts(db, req.auth!).map(({ id, versions }) => {
      const tip = versions[versions.length - 1];
      return { draftId: id, revision: tip.revision, event: tip.rule.event, updatedAt: tip.createdAt };
    });
    res.json({ ...base, items, scope: currentScope(req.auth!) });
  });
  router.get('/scope', (req, res) => {
    res.json({ ...base, scope: currentScope(req.auth!) });
  });

  router.get('/:draftId', (req, res) => {
    const id = draftIdSchema.safeParse(req.params.draftId);
    const draft = id.success && readTaskRuleDrafts(db, req.auth!).find(value => value.id === id.data);
    if (!draft) return fail(res, 'DRAFT_UNAVAILABLE');
    res.json({ ...base, draftId: draft.id, versions: draft.versions.map(publicTaskRuleVersion), scope: currentScope(req.auth!) });
  });

  const mutate = (operation: 'save' | 'restore'): RequestHandler => (req, res) => {
    const id = draftIdSchema.safeParse(req.params.draftId);
    const parsed = operation === 'save' ? saveTaskRuleDraft.safeParse(req.body) : restoreTaskRuleDraft.safeParse(req.body);
    if (!id.success || !parsed.success) return fail(res, 'INVALID_DRAFT');
    const command = 'rule' in parsed.data
      ? { ...parsed.data, operation: 'save' as const }
      : { ...parsed.data, operation: 'restore' as const };
    const expected = expectedScope(req.get(taskRuleDraftScopeHeader));
    const outcome = appendTaskRuleVersion(db, req.auth!, id.data, command, expected ? { expected, current: currentScope } : undefined);
    if (outcome.code) return fail(res, outcome.code);
    res.json({ ...base, draftId: id.data, version: outcome.version, scope: currentScope(req.auth!) });
  };
  router.post('/:draftId/versions', mutate('save'));
  router.post('/:draftId/restore', mutate('restore'));

  const simulate = (advance: boolean): RequestHandler => (req, res) => {
    const id = draftIdSchema.safeParse(req.params.draftId);
    const input = (advance ? decision : preview).safeParse(req.body);
    const expected = expectedScope(req.get(taskRuleDraftScopeHeader));
    if (advance && !expected) return fail(res, 'DRAFT_SCOPE_CHANGED');
    if (!id.success || !input.success) return fail(res, 'INVALID_DRAFT');
    const { revision, taskId } = input.data;
    const outcome = db.transaction(() => {
      const actor = currentTaskPreviewActor(db, req.auth!);
      if (!actor) return { problem: 'FORBIDDEN' } as const;
      if (expected && !sameTaskRuleDraftScope(expected, currentScope(actor))) return { problem: 'DRAFT_SCOPE_CHANGED' } as const;
      const draft = readTaskRuleDrafts(db, actor, advance).find(value => value.id === id.data);
      const version = draft?.versions.find(value => value.revision === revision);
      if (!version) return { problem: 'DRAFT_UNAVAILABLE' } as const;
      const [task] = sync.collectionReferences(actor, 'tasks', [taskId]) ?? [];
      if (!task?.d || task.deleted) return { problem: 'TASK_UNAVAILABLE' } as const;
      const result = simulateTaskAutomation(version.rule,
        { kind: version.rule.event, occurredAt: new Date().toISOString() }, task.d,
        { canSimulateRules: true, canReadTask: true });
      // Only non-publishable drafts get interactive rehearsal. Historical previews remain read-only.
      const progress = result.status === 'matched' && draft?.versions.at(-1) === version &&
          !taskAutomationRuleSchema.safeParse(version.rule).success
        ? rehearseRule(db, actor, id.data, revision, taskId, task.v, result, advance ? decision.parse(input.data) : undefined)
        : undefined;
      if (advance && !progress) return { problem: 'REHEARSAL_CHANGED' } as const;
      return { result, taskVersion: task.v, scope: currentScope(actor), progress };
    });
    if (outcome.problem) return fail(res, outcome.problem);
    res.json({ ...base, mode: 'preview', draftId: id.data, revision, taskId, ...outcome });
  };
  router.post('/:draftId/preview', simulate(false));
  router.post('/:draftId/rehearse', simulate(true));
  return router;
}
