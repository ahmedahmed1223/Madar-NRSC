import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { taskAutomationRuleSchema } from '../shared/automationSimulation';
import { taskAutomationControlSchema, taskAutomationPublicationLimit, taskAutomationReviewedLimit, TASK_AUTOMATION_PERMISSION, type TaskAutomationPublication } from '../shared/taskAutomationRuntime';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';
import { readTaskRuleDrafts } from './taskAutomationDrafts';
import {
  canPublishTaskAutomation, readTaskAutomationPolicy, writeTaskAutomationPolicy,
} from './taskAutomationRuntimePolicy';
import { enqueueReviewedTaskRun, readTaskAutomationRuns } from './taskAutomationRuntimeWorker';
import { pendingTaskDecision, reviewedTaskPlan, reviewedTaskRunsEnabled } from './taskAutomationReviewedRun';

const changed = () => new BusinessWriteError(409, 'تغيّرت قواعد التشغيل. أعد عرضها قبل اعتماد التغيير.');

export function taskAutomationRuntimeRouter(db: NewsroomDatabase, allowPilot = false) {
  const enabled = () => allowPilot && reviewedTaskRunsEnabled();
  const router = Router();
  const epoch = randomUUID();
  const scopeFor = ({ user }: AuthContext) => createHash('sha256').update(JSON.stringify([
    db.dbId, db.generation, db.tombstoneFloor(), epoch, user.id, user.stationId, user.departmentId,
  ])).digest('hex');
  router.use(requirePermission(TASK_AUTOMATION_PERMISSION), (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  const authorize = (auth: AuthContext, hold = false) => {
    const actor = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId }, hold);
    if (!actor || !canPublishTaskAutomation(db, actor)) throw new BusinessWriteError(403, 'يتطلب اعتماد القواعد محطة محددة وصلاحية إدارة الأتمتة.');
    return actor;
  };

  router.get('/', (req, res) => {
    const data = db.transaction(() => {
      const actor = authorize(req.auth!);
      const current = readTaskAutomationPolicy(db);
      const publications = current.publications.filter(item => item.ownerId === actor.user.id &&
        item.stationId === actor.user.stationId && item.departmentId === (actor.user.departmentId ?? null));
      const ids = new Set(publications.map(item => item.id));
      const runs = readTaskAutomationRuns(db, actor.user.id);
      const now = new Date();
      const inbox = enabled() && current.publications.flatMap(publication => {
        const pending = pendingTaskDecision(db, actor, publication, now);
        return pending ? [pending.item] : [];
      });
      return { scope: scopeFor(actor), version: current.version, publications, ...(inbox && { reviewedRunsEnabled: true, inbox }),
        pending: runs.pending.filter(run => ids.has(run.publicationId)), recent: runs.recent.filter(run => ids.has(run.publicationId)) };
    });
    res.json({ data });
  });

  router.put('/', (req, res) => {
    const parsed = taskAutomationControlSchema.safeParse(req.body);
    if (!parsed.success) throw new BusinessWriteError(400, 'راجع إجراء الأتمتة والإصدار قبل التأكيد.');
    const input = parsed.data;
    const data = db.transaction(() => {
      const actor = authorize(req.auth!, true);
      if (input.scope !== scopeFor(actor)) throw changed();
      const state = readTaskAutomationPolicy(db, true);
      const sameScope = (item: TaskAutomationPublication) => item.ownerId === actor.user.id &&
        item.stationId === actor.user.stationId && item.departmentId === (actor.user.departmentId ?? null);
      if ((input.action === 'run-once' || input.action === 'decide') && !enabled()) {
        throw new BusinessWriteError(403, 'تشغيل الفروع غير متاح في هذه البيئة.');
      }
      const anchor = state.publications.find(item => item.id === ('publicationId' in input ? input.publicationId : input.requestId));
      const now = new Date();
      if (input.action === 'decide') {
        const target = anchor?.reviewed;
        if (!anchor || !target || anchor.ownerId === actor.user.id) throw new BusinessWriteError(403, 'يتطلب القرار مراجعًا مستقلًا.');
        const stamp = { userId: actor.user.id, decidedAt: now.toISOString() };
        const rejecting = input.decision === 'reject';
        const prior = rejecting ? target.rejectedBy : input.stage === 'review' ? target.reviewer : target.finalApprover;
        if (prior?.userId === actor.user.id && (!rejecting || !!target.reviewer === (input.stage === 'final'))) {
          return { version: state.version, publicationId: anchor.id, stage: target.stage };
        }
        if (input.expectedVersion !== state.version || input.stage !== target.stage) throw changed();
        const pending = pendingTaskDecision(db, actor, anchor, now, true);
        if (!pending) throw new BusinessWriteError(409, 'تعذّر اعتماد الطلب. راجع النطاق والإصدار والموافقات ثم حدّث القائمة.');
        const version = state.version + 1;
        const stage = rejecting ? 'rejected' : input.stage === 'review' ? 'final' : 'approved';
        const publication: TaskAutomationPublication = {
          ...anchor, disabledAt: rejecting ? stamp.decidedAt : anchor.disabledAt,
          reviewed: { ...target, stage, ...(rejecting ? { rejectedBy: stamp }
            : input.stage === 'review' ? { reviewer: stamp } : { finalApprover: stamp }) },
        };
        writeTaskAutomationPolicy(db, { version, publications: state.publications.map(p => p.id === anchor.id ? publication : p) });
        if (stage === 'approved') enqueueReviewedTaskRun(db, pending.task, publication);
        const action = rejecting ? 'TASK_AUTOMATION_RUN_REJECTED' :
          stage === 'final' ? 'TASK_AUTOMATION_RUN_REVIEWED' : 'TASK_AUTOMATION_RUN_APPROVED';
        recordAuditEntry(db, actor.user, action, 'TASK_AUTOMATION', anchor.id, 'INFO',
          [anchor.draftId, anchor.revision, target.targetStationId, target.targetDepartmentId, target.taskId, target.branch, input.stage].filter(Boolean).join(' · '), req.ip);
        return { version, publicationId: anchor.id, stage };
      }
      if (anchor && !sameScope(anchor)) throw new BusinessWriteError(404, 'القاعدة غير متاحة لهذا النطاق.');
      if (input.action === 'publish' && anchor) {
        if (anchor.reviewed || anchor.draftId !== input.draftId || anchor.revision !== input.revision ||
          Date.parse(anchor.expiresAt) - Date.parse(anchor.publishedAt) !== input.activeHours * 3_600_000) throw changed();
        return { version: state.version, publication: anchor };
      }
      if (input.action === 'run-once' && anchor) {
        if (anchor.draftId !== input.draftId || anchor.revision !== input.revision || anchor.reviewed?.cursor !== input.cursor ||
          anchor.reviewed.taskId !== input.taskId || anchor.reviewed.branch !== input.branch) throw changed();
        return { version: state.version, publication: anchor };
      }
      if (input.action === 'disable' && anchor?.disabledAt) return { version: state.version, publication: anchor };
      if (state.version !== input.expectedVersion) throw changed();

      let publication: TaskAutomationPublication;
      let publications: TaskAutomationPublication[];
      const remaining = state.publications.filter(item => Date.parse(item.expiresAt) + 32 * 86_400_000 > now.getTime());
      const reviewedCount = remaining.filter(item => item.reviewed).length;
      if (input.action === 'run-once') {
        if (remaining.some(item => sameScope(item) && item.reviewed?.cursor === input.cursor)) throw changed();
        const plan = reviewedTaskPlan(db, actor, input.draftId, input.revision, input, now, true);
        if (!plan) throw changed();
        if (reviewedCount >= taskAutomationReviewedLimit) throw new BusinessWriteError(409, 'بلغ سجل الاعتمادات حدّه الحالي.');
        publication = {
          id: input.requestId, draftId: input.draftId, revision: input.revision, rule: plan.rule,
          ownerId: actor.user.id, stationId: actor.user.stationId!, departmentId: actor.user.departmentId ?? null,
          publishedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 10 * 60_000).toISOString(), disabledAt: null,
          reviewed: { taskId: input.taskId, taskVersion: plan.taskVersion, cursor: input.cursor, branch: input.branch,
            stage: 'review', targetStationId: plan.task.stationId, targetDepartmentId: plan.task.departmentId ?? null },
        };
        publications = [...remaining, publication];
      } else if (input.action === 'publish') {
        const rule = readTaskRuleDrafts(db, actor).find(item => item.id === input.draftId)?.versions.find(v => v.revision === input.revision);
        if (!rule) throw new BusinessWriteError(404, 'إصدار المسودة المطلوب غير متاح.');
        const executable = taskAutomationRuleSchema.safeParse(rule.rule);
        if (!executable.success) throw new BusinessWriteError(400, 'هذا الإصدار للمحاكاة فقط. لا يمكن نشر الفروع أو طلبات الموافقة أو حدث المراجعة.');
        if (remaining.length - reviewedCount >= taskAutomationPublicationLimit) throw new BusinessWriteError(409, 'بلغت القواعد المحفوظة حدها الحالي.');
        publication = {
          id: input.requestId, draftId: input.draftId, revision: input.revision, rule: executable.data,
          ownerId: actor.user.id, stationId: actor.user.stationId!, departmentId: actor.user.departmentId ?? null,
          publishedAt: now.toISOString(), expiresAt: new Date(now.getTime() + input.activeHours * 3_600_000).toISOString(),
          disabledAt: null,
        };
        publications = remaining.map(item => sameScope(item) && item.draftId === publication.draftId && !item.disabledAt
          ? { ...item, disabledAt: now.toISOString() } : item);
        publications.push(publication);
      } else {
        if (!anchor) throw new BusinessWriteError(404, 'القاعدة غير متاحة لهذا النطاق.');
        publication = { ...anchor, disabledAt: now.toISOString() };
        publications = state.publications.map(item => item.id === anchor.id ? publication : item);
      }
      const version = state.version + 1;
      writeTaskAutomationPolicy(db, { version, publications });
      const action = input.action === 'run-once' ? 'TASK_AUTOMATION_RUN_REQUESTED'
        : input.action === 'publish' ? 'TASK_AUTOMATION_PUBLISHED' : 'TASK_AUTOMATION_DISABLED';
      const detail = 'إصدار قاعدة المهام ' + publication.revision +
        (publication.reviewed ? ' · ' + [publication.draftId, publication.reviewed.branch, publication.reviewed.targetStationId,
          publication.reviewed.targetDepartmentId, publication.reviewed.taskId].filter(Boolean).join(' · ') : '');
      recordAuditEntry(db, actor.user, action, 'TASK_AUTOMATION', publication.id, 'INFO', detail, req.ip);
      return { version, publication };
    });
    res.json({ data });
  });
  return router;
}
