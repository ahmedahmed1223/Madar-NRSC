import { createHash, randomUUID } from 'node:crypto';
import { Router, type Response } from 'express';
import { z } from 'zod';
import {
  defaultLocalWorkspacePolicy, localWorkspacePolicyUpdateSchema, localWorkspacePolicySchema,
  type LocalWorkspacePolicyValues,
} from '../../shared/aiWorkspaceLocalSettings';
import { currentBusinessActor, requirePermission, type AuthContext } from '../auth';
import { recordAuditEntry } from '../businessAudit';
import type { NewsroomDatabase } from '../db';
import { createLocalChatAdapter } from './localChat';

const policyKey = 'integrations.aiWorkspace.localPolicy.v1';
const storedPolicySchema = z.strictObject({ revision: z.uuid(), values: localWorkspacePolicySchema });
type StoredPolicy = z.infer<typeof storedPolicySchema>;
type PolicyDatabase = Pick<NewsroomDatabase, 'getMeta' | 'lockMeta'>;

function parseStoredPolicy(raw: string | null): StoredPolicy | undefined {
  if (raw === null || raw === '') return;
  const parsed = storedPolicySchema.safeParse(JSON.parse(raw));
  if (!parsed.success) throw new Error('LOCAL_AI_POLICY_INVALID');
  return parsed.data;
}

/** Exact deployment signal only. Never probes Ollama or a configured endpoint. */
export function localWorkspaceServiceCloudDisabled(value: string | undefined = process.env.OLLAMA_NO_CLOUD): boolean {
  return value?.trim().toLowerCase() === 'true' || value?.trim() === '1';
}

/** Runtime read; with hold=true the caller must already be in a transaction. */
export function readLocalWorkspacePolicy(db: PolicyDatabase, hold = false) {
  const raw = hold ? db.lockMeta(policyKey, '') : db.getMeta(policyKey);
  const stored = parseStoredPolicy(raw);
  return {
    revision: stored?.revision ?? null,
    ...structuredClone(stored?.values ?? defaultLocalWorkspacePolicy),
  } satisfies { revision: string | null } & LocalWorkspacePolicyValues;
}

function version(db: Pick<NewsroomDatabase, 'dbId' | 'generation'>, actor: AuthContext, policy: ReturnType<typeof readLocalWorkspacePolicy>) {
  return createHash('sha256').update(JSON.stringify([db.dbId, db.generation, actor.user.id, actor.sessionId, policy.revision, policy])).digest('hex');
}

/** Admin API for an independently provisioned, cloud-disabled Ollama service. */
export function aiWorkspaceLocalSettingsRouter(
  db: NewsroomDatabase,
  options: { serviceCloudDisabled?: () => boolean; transport?: typeof createLocalChatAdapter } = {},
): Router {
  const router = Router();
  const route = '/api/v1/admin/ai/workspace-local-settings';
  const guard = [requirePermission('system.settings')];
  const cloudDisabled = options.serviceCloudDisabled ?? (() => localWorkspaceServiceCloudDisabled());
  const makeAdapter = options.transport ?? createLocalChatAdapter;
  const currentAdmin = (initial: AuthContext, hold = false) => {
    const session = db.getSession(initial.sessionId, hold);
    if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return;
    const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, hold);
    if (!actor?.can('system.settings') || !['ADMIN', 'SUPER_ADMIN'].includes(actor.user.role) ||
      actor.user.stationId !== initial.user.stationId || actor.user.departmentId !== initial.user.departmentId ||
      actor.user.role !== initial.user.role) return;
    return actor;
  };
  const state = (actor: AuthContext) => {
    const policy = readLocalWorkspacePolicy(db);
    return { version: version(db, actor, policy), policy, saved: policy.revision !== null, serviceCloudDisabled: cloudDisabled() };
  };
  const failure = (res: Response, status: number, code: string, error: string) => res.status(status).json({ success: false, code, error });

  router.get(route, ...guard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const data = db.transaction(() => {
        const actor = currentAdmin(req.auth!, true);
        return actor && state(actor);
      });
      if (!data) return failure(res, 403, 'FORBIDDEN', 'لا تملك صلاحية إدارة إعداد التوليد المحلي.');
      return res.json({ success: true, data });
    } catch {
      return failure(res, 503, 'LOCAL_AI_SETTINGS_UNAVAILABLE', 'تعذّرت قراءة إعداد التوليد المحلي.');
    }
  });

  router.put(route, ...guard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const input = localWorkspacePolicyUpdateSchema.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !input.success) {
      return failure(res, 400, 'LOCAL_AI_SETTINGS_INVALID', 'راجع قائمة الأسماء المحلية والنموذج الافتراضي.');
    }
    try {
      const result = db.transaction(() => {
        const actor = currentAdmin(req.auth!, true);
        if (!actor) return { kind: 'forbidden' as const };
        if (input.data.values.enabled && !cloudDisabled()) return { kind: 'cloud-disabled' as const };
        const current = readLocalWorkspacePolicy(db, true);
        if (version(db, actor, current) !== input.data.expectedVersion) return { kind: 'changed' as const };
        // Older settings clients omit these controls. Never reset a restriction on their behalf.
        if (current.capabilities) {
          input.data.values.capabilities = { ...current.capabilities, ...input.data.values.capabilities };
        }
        const next: StoredPolicy = { revision: randomUUID(), values: input.data.values };
        const blocked = Object.entries(next.values.capabilities ?? {}).filter(([, allowed]) => !allowed).map(([name]) => name);
        db.setMeta(policyKey, JSON.stringify(next));
        recordAuditEntry(db, actor.user, 'AI_WORKSPACE_LOCAL_POLICY_UPDATED', 'settings', policyKey, 'INFO',
          `${next.values.enabled ? 'تفعيل' : 'إيقاف'} التوليد المحلي؛ ${next.values.allowedModels.length} نموذجًا محليًا، ${next.values.remote?.routes.length ?? 0} نموذجًا خارجيًا، بحث ويب تلقائي ${next.values.remote?.webSearchModels?.length ?? 0}، سياق خارجي ${next.values.remote?.allowContext ? "بمراجعة" : next.values.remote?.allowHistoryOnly ? "سجل المحادثة بمراجعة" : "معطّل"}، موافقة الجلسة ${next.values.remote?.allowSessionApproval === false ? "معطّلة" : "متاحة"}، القدرات المعطّلة ${blocked.join(", ") || "لا توجد"}`, req.ip);
        return { kind: 'saved' as const, data: state(actor) };
      });
      if (result.kind === 'forbidden') return failure(res, 403, 'FORBIDDEN', 'لم تعد صلاحية إدارة الإعداد متاحة.');
      if (result.kind === 'cloud-disabled') return failure(res, 409, 'LOCAL_AI_CLOUD_NOT_DISABLED', 'لا يمكن تفعيل التوليد قبل إثبات تعطيل الاتصالات السحابية في خدمة Ollama المحلية.');
      if (result.kind === 'changed') return failure(res, 409, 'LOCAL_AI_SETTINGS_CHANGED', 'تغيّرت الإعدادات. حدّثها ثم أعد الحفظ.');
      return res.json({ success: true, data: result.data });
    } catch {
      return failure(res, 503, 'LOCAL_AI_SETTINGS_UNAVAILABLE', 'تعذّر حفظ إعداد التوليد المحلي.');
    }
  });

  const checkInput = z.strictObject({
    expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
    model: z.string().trim().min(1).max(120),
  });
  router.post(route + '/check', ...guard, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const input = checkInput.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !input.success) {
      return failure(res, 400, 'LOCAL_AI_CHECK_INVALID', 'اختر نموذجًا محليًا محفوظًا ثم أعد الفحص.');
    }
    try {
      const preflight = db.transaction(() => {
        const actor = currentAdmin(req.auth!, true);
        if (!actor) return 'forbidden' as const;
        if (!cloudDisabled()) return 'cloud-disabled' as const;
        const policy = readLocalWorkspacePolicy(db, true);
        if (version(db, actor, policy) !== input.data.expectedVersion) return 'changed' as const;
        if (!policy.allowedModels.includes(input.data.model)) return 'model-not-allowed' as const;
        return { actor, policy };
      });
      if (preflight === 'forbidden') return failure(res, 403, 'FORBIDDEN', 'لا تملك صلاحية فحص نموذج محلي.');
      if (preflight === 'cloud-disabled') return failure(res, 409, 'LOCAL_AI_CLOUD_NOT_DISABLED', 'تعطيل الاتصالات السحابية في خدمة Ollama غير مؤكد.');
      if (preflight === 'changed') return failure(res, 409, 'LOCAL_AI_SETTINGS_CHANGED', 'تغيّرت الإعدادات. حدّثها قبل فحص النموذج.');
      if (preflight === 'model-not-allowed') return failure(res, 400, 'LOCAL_AI_MODEL_NOT_ALLOWED', 'النموذج غير موجود في القائمة المحلية المحفوظة.');

      try {
        const adapter = makeAdapter({ enabled: false, cloudDisabled: true, models: preflight.policy.allowedModels });
        await adapter.checkModel(input.data.model);
      } catch (cause) {
        const code = cause instanceof Error ? cause.message : '';
        if (code === 'LOCAL_CHAT_NOT_CONFIGURED') return failure(res, 409, 'LOCAL_AI_CLOUD_NOT_DISABLED', 'تعطيل الاتصالات السحابية في خدمة Ollama غير مؤكد.');
        if (code === 'LOCAL_MODEL_NOT_ALLOWED') return failure(res, 400, 'LOCAL_AI_MODEL_NOT_ALLOWED', 'النموذج غير موجود في القائمة المحلية المحفوظة.');
        if (code === 'LOCAL_MODEL_UNVERIFIED') return failure(res, 422, 'LOCAL_AI_MODEL_UNAVAILABLE', 'لم يتأكد وجود هذا النموذج محليًا.');
        return failure(res, 503, 'LOCAL_AI_CHECK_UNAVAILABLE', 'تعذّر فحص خدمة Ollama المحلية. تحقق من تشغيلها ثم أعد الفحص.');
      }

      const current = db.transaction(() => {
        const actor = currentAdmin(req.auth!, true);
        if (!actor) return 'forbidden' as const;
        if (!cloudDisabled()) return 'cloud-disabled' as const;
        const policy = readLocalWorkspacePolicy(db, true);
        if (version(db, actor, policy) !== input.data.expectedVersion) return 'changed' as const;
        if (!policy.allowedModels.includes(input.data.model)) return 'model-not-allowed' as const;
        return 'ready' as const;
      });
      if (current === 'forbidden') return failure(res, 403, 'FORBIDDEN', 'لم تعد صلاحية فحص النموذج متاحة.');
      if (current === 'cloud-disabled') return failure(res, 409, 'LOCAL_AI_CLOUD_NOT_DISABLED', 'تعطيل الاتصالات السحابية في خدمة Ollama غير مؤكد.');
      if (current === 'changed') return failure(res, 409, 'LOCAL_AI_SETTINGS_CHANGED', 'تغيّرت الإعدادات أثناء الفحص. حدّثها ثم أعد الفحص.');
      if (current === 'model-not-allowed') return failure(res, 409, 'LOCAL_AI_MODEL_NOT_ALLOWED', 'تغيّرت قائمة النماذج أثناء الفحص. حدّثها ثم أعد الفحص.');
      return res.json({ success: true, data: { model: input.data.model, status: 'available', checkedAt: new Date().toISOString() } });
    } catch {
      return failure(res, 503, 'LOCAL_AI_SETTINGS_UNAVAILABLE', 'تعذّر التحقق من إعدادات النموذج المحلي.');
    }
  });

  return router;
}
