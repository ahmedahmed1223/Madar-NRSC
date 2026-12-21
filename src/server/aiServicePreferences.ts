import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { aiServicePreferencesSchema, type AiServicePreferences } from '../shared/aiServicePreferences';
import { defaultAiFinOpsPolicy } from '../shared/aiFinOps';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { AppConfig } from './config';
import { parseAiTextTariffs } from './aiUsagePricing';
import { readAiMonetaryBudget } from './aiMonetaryBudget';
import { readAiFinOps } from './aiFinOps';
import type { NewsroomDatabase } from './db';

const preferenceKey = 'integrations.aiGateway.servicePreferences.v1';
const stored = z.strictObject({ revision: z.uuid(), values: aiServicePreferencesSchema });
type PreferenceStore = Pick<NewsroomDatabase, 'dbId' | 'generation' | 'getMeta'>;
const digest = (...parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const parseStoredPreferences = (raw: string | null) => raw ? stored.parse(JSON.parse(raw)) : undefined;
const reportsEnabled = (values: AiServicePreferences) => values.meteringEnabled && values.reportsEnabled;

function fromEnvironment(base: AppConfig): AiServicePreferences {
  return {
    generationEnabled: true, catalogEnabled: base.aiProviderCatalogEnabled,
    checks: { openai: base.openAiConnectionCheckEnabled, gemini: base.geminiConnectionCheckEnabled, openrouter: base.openRouterConnectionCheckEnabled,
      anthropic: base.anthropicConnectionCheckEnabled, deepseek: base.deepSeekConnectionCheckEnabled,
    },
    meteringEnabled: base.aiPersonalUsageSummaryEnabled, reportsEnabled: base.aiAdminUsageReportEnabled,
    defaultProvider: base.defaultAiProvider,
    fallbackProviders: [],
    providerEnabled: base.aiProviderEnabled, featureRoutes: {},
    monetaryBudgets: base.aiUsage.monetaryBudgets, textTariffs: null, finOps: defaultAiFinOpsPolicy,
    models: { openai: base.openai.model, gemini: base.gemini.model, openrouter: base.openrouter.model,
      anthropic: base.anthropic.model, deepseek: base.deepseek.model, ollama: base.ollama.model, custom: base.custom.model,
    },
    dailyRequests: base.aiUsage.dailyRequests, roleLimits: base.aiUsage.roleLimits, pointLimits: base.aiUsage.pointLimits,
    scopedRequestLimits: base.aiUsage.scopedRequestLimits,
    requireKnownAttemptCost: base.aiUsage.requireKnownAttemptCost,
  };
}

function project(db: PreferenceStore, base: AppConfig, raw: string | null) {
  const saved = parseStoredPreferences(raw);
  const values = saved?.values ?? fromEnvironment(base);
  return {
    values, saved: !!saved,
    revision: digest(db.dbId, db.generation, saved?.revision ?? null, values),
  };
}

/** Read-only runtime snapshot. No credential is stored in this record or returned by its admin API. */
export function readAiServicePreferences(db: PreferenceStore, base: AppConfig) {
  return project(db, base, db.getMeta(preferenceKey));
}

/** The scheduler has checked the environment defaults. Lock the override, including its first save, through the export commit. */
export function lockSavedAiUsageReportPolicy(db: Pick<NewsroomDatabase, 'lockMeta'>) {
  const saved = parseStoredPreferences(db.lockMeta(preferenceKey, ''));
  return !saved || reportsEnabled(saved.values);
}

export function lockSavedAiUsageRetentionPolicy(db: Pick<NewsroomDatabase, 'lockMeta'>, fallbackDays: number) {
  const saved = parseStoredPreferences(db.lockMeta(preferenceKey, ''));
  return saved?.values.finOps.retentionDays ?? fallbackDays;
}

export function lockWorkspaceRetentionDays(db: Pick<NewsroomDatabase, 'lockMeta'>) {
  return parseStoredPreferences(db.lockMeta(preferenceKey))?.values.finOps.conversationDays ?? 0;
}

export function lockSavedAiFinOpsAlertPolicy(db: Pick<NewsroomDatabase, 'lockMeta'>) {
  const saved = parseStoredPreferences(db.lockMeta(preferenceKey, ''));
  return saved && { policy: saved.values.finOps, budgets: saved.values.monetaryBudgets };
}

export function effectiveAiServiceConfig(db: PreferenceStore & Pick<NewsroomDatabase, 'lockMeta'>, base: AppConfig, hold = false) {
  const snapshot = hold ? project(db, base, db.lockMeta(preferenceKey, '')) : readAiServicePreferences(db, base);
  const value = snapshot.values;
  const config: AppConfig = {
    ...base,
    gemini: { ...base.gemini, model: value.models.gemini },
    openai: { ...base.openai, model: value.models.openai },
    openrouter: { ...base.openrouter, model: value.models.openrouter },
    anthropic: { ...base.anthropic, model: value.models.anthropic },
    deepseek: { ...base.deepseek, model: value.models.deepseek },
    ollama: { ...base.ollama, model: value.models.ollama },
    custom: { ...base.custom, model: value.models.custom },
    defaultAiProvider: value.defaultProvider,
    aiFallbackProviders: value.fallbackProviders,
    aiProviderEnabled: value.providerEnabled,
    aiUsageTextTariffs: value.textTariffs === null ? base.aiUsageTextTariffs : parseAiTextTariffs(JSON.stringify(value.textTariffs)),
    aiProviderCatalogEnabled: value.catalogEnabled,
    openAiConnectionCheckEnabled: value.checks.openai,
    geminiConnectionCheckEnabled: value.checks.gemini,
    openRouterConnectionCheckEnabled: value.checks.openrouter,
    anthropicConnectionCheckEnabled: value.checks.anthropic,
    deepSeekConnectionCheckEnabled: value.checks.deepseek,
    aiPersonalUsageSummaryEnabled: value.meteringEnabled,
    aiAdminUsageReportEnabled: reportsEnabled(value),
    aiProviderManagedWebSearch: value.finOps.providerManagedWebSearch === true,
    aiUsage: {
      ...base.aiUsage, monetaryBudgets: value.monetaryBudgets, dailyRequests: value.dailyRequests, roleLimits: value.roleLimits,
      pointLimits: value.pointLimits,
      scopedRequestLimits: value.scopedRequestLimits, requireKnownAttemptCost: value.requireKnownAttemptCost,
    },
  };
  return { config, generationEnabled: value.generationEnabled, featureRoutes: value.featureRoutes, revision: snapshot.revision };
}

const update = z.strictObject({
  confirmConversationDays: z.int().positive().optional(),
  expectedVersion: z.string().regex(/^[a-f0-9]{64}$/),
  values: aiServicePreferencesSchema,
});

export function aiServicePreferencesRouter(db: NewsroomDatabase, base: AppConfig) {
  const router = Router();
  const path = '/api/v1/admin/ai/service-settings';
  const guard = [requirePermission('system.settings')];
  const currentAdmin = (initial: AuthContext, hold = false) => {
    const session = db.getSession(initial.sessionId, hold);
    if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return;
    const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, hold);
    if (!actor?.can('system.settings') || !['ADMIN', 'SUPER_ADMIN'].includes(actor.user.role) ||
        actor.user.stationId !== initial.user.stationId || actor.user.departmentId !== initial.user.departmentId ||
        actor.user.role !== initial.user.role) return;
    return actor;
  };
  const version = (actor: AuthContext, revision: string) => digest(actor.sessionId, actor.user.id, revision);
  const canSetRetention = (actor: AuthContext) => base.aiWorkspaceRetentionEnabled &&
    actor.user.role === 'SUPER_ADMIN' && actor.user.stationScopeIds == null;
  const response = (actor: AuthContext, state: ReturnType<typeof readAiServicePreferences>) => ({
    ...(canSetRetention(actor) && { canSetConversationDays: true }),
    version: version(actor, state.revision), values: state.values, saved: state.saved,
    encryptionConfigured: db.hasStoredSecretsEncryption(),
    inheritedTextTariffs: base.aiUsageTextTariffs.map(({ basis: _basis, pricedAt, validUntil, ...tariff }) => ({
      ...tariff, pricedAt: new Date(pricedAt).toISOString(), validUntil: new Date(validUntil).toISOString(),
    })),
    spend: readAiMonetaryBudget(db, state.values.monetaryBudgets),
    finOps: readAiFinOps(db, state.values.finOps, state.values.monetaryBudgets, base.aiUsageRetentionDays),
  });
  const failure = (res: import('express').Response, status: number, code: string, error: string) =>
    res.status(status).json({ success: false, code, error });

  router.get(path, ...guard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    try {
      const data = db.transaction(() => {
        const actor = currentAdmin(req.auth!, true);
        return actor && response(actor, readAiServicePreferences(db, base));
      });
      if (!data) return failure(res, 403, 'FORBIDDEN', 'لا تملك صلاحية إدارة خدمة الذكاء الاصطناعي.');
      return res.json({ success: true, data });
    } catch {
      return failure(res, 503, 'AI_SERVICE_SETTINGS_UNAVAILABLE', 'تعذّر قراءة إعدادات الخدمة.');
    }
  });
  router.put(path, ...guard, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const input = update.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !input.success)
      return failure(res, 400, 'AI_SERVICE_SETTINGS_INVALID', 'راجع إعداد المزوّدين والنماذج والحصص والأسعار والتقارير.');
    try {
      const result = db.transaction(() => {
        const actor = currentAdmin(req.auth!, true);
        if (!actor) return { kind: 'forbidden' as const };
        const current = project(db, base, db.lockMeta(preferenceKey, ''));
        if (version(actor, current.revision) !== input.data.expectedVersion) return { kind: 'changed' as const };
        const oldDays = current.values.finOps.conversationDays ?? 0;
        const days = input.data.values.finOps.conversationDays ?? 0;
        if (days !== oldDays) {
          if (!canSetRetention(actor) || days && input.data.confirmConversationDays !== days) return { kind: 'forbidden' as const };
          recordAuditEntry(db, actor.user, 'AI_CONVERSATION_RETENTION_CHANGED', 'settings', preferenceKey, 'WARNING',
            `تغيير أيام الاحتفاظ بالمحادثات من ${oldDays} إلى ${days} · الصفر يوقف الحذف`, req.ip);
        }
        db.setMeta(preferenceKey, JSON.stringify({ revision: randomUUID(), values: input.data.values }));
        recordAuditEntry(db, actor.user, 'AI_SERVICE_SETTINGS_UPDATED', 'settings', preferenceKey, 'INFO',
          'تحديث إعدادات تشغيل المساعد والمزوّدين والحصص. هدف التنبيه الشهري بالدولار ' +
          (input.data.values.finOps.monthlyEstimateUsd ?? 'غير محدد') + '، بحث الويب وفق حدود المزوّد ' +
          (input.data.values.finOps.providerManagedWebSearch ? 'مسموح' : 'معطّل') + '.', req.ip);
        return { kind: 'saved' as const, data: response(actor, readAiServicePreferences(db, base)) };
      });
      if (result.kind === 'forbidden') return failure(res, 403, 'FORBIDDEN', 'تغيّرت صلاحية إدارة الخدمة.');
      if (result.kind === 'changed') return failure(res, 409, 'AI_SERVICE_SETTINGS_CHANGED', 'تغيّرت إعدادات الخدمة أو الجلسة. أعد تحميلها ثم راجع التغييرات.');
      return res.json({ success: true, data: result.data });
    } catch {
      return failure(res, 503, 'AI_SERVICE_SETTINGS_UNAVAILABLE', 'تعذّر تأكيد حفظ إعدادات الخدمة.');
    }
  });
  return router;
}
