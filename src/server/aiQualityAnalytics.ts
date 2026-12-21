import { randomUUID } from 'node:crypto';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { runCopilot } from './ai';
import { isCopilotRequestKey } from './aiBudget';
import {
  dispatchVaultCopilot, getCopilotVaultPin, hasAiVaultSelection,
  lockUnmanagedCopilotCredential,
} from './aiCredentialVault';
import { buildEditorialStyleGuidance } from './aiEditorialGuidance';
import { policyPrompt } from '../shared/aiEditorialPolicy';
import { activeStationPolicy } from './aiStudioGovernanceRouter';
import { effectiveAiServiceConfig } from './aiServicePreferences';
import { prepareAiAttemptRuntime, prepareLocalAiAttemptRuntime, withAiAttemptSettlement } from './aiWorkspace/attemptGateway';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import { AI_PROVIDERS, aiAdapterHasDestination, hasAiEnvironmentConnection, type AiProvider, type AppConfig } from './config';
import { CopilotConnectorError, copilotProviderNotice } from './copilotConnectorResult';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { BusinessWriteError } from './postgres/businessCommands';
import type { EditorialExemplar, PromptRecord } from '../shared/aiStudioGovernance';

const FEEDBACK_STORE_KEY = 'aiStudio.qualityFeedback.v1';
const GOVERNANCE_STORE_KEY = 'aiStudio.editorialGovernance.v1';
const MAX_FEEDBACK_BUCKETS = 500;

interface FeedbackBucket {
  feature: string;
  provider: string;
  model: string;
  stationId: string;
  applied: number;
  edited: number;
  dismissed: number;
  updatedAt: number;
}

type FeedbackStore = Record<string, FeedbackBucket>;

const feedbackInputSchema = z.strictObject({
  feature: z.string().trim().min(1).max(60),
  provider: z.string().trim().min(1).max(40),
  model: z.string().trim().max(120).optional(),
  outcome: z.enum(['applied', 'edited', 'dismissed']),
});

const compareSideSchema = z.strictObject({
  provider: z.enum(AI_PROVIDERS),
  model: z.string().trim().min(1).max(120),
  promptKey: z.string().trim().min(2).max(64).optional(),
  promptVersion: z.int().positive().optional(),
});

const abCompareSchema = z.strictObject({
  domain: z.enum(['news', 'programmes']),
  exemplarId: z.string().trim().min(1).max(120),
  mode: z.enum(['TV_REWRITE', 'PROOFREAD', 'PROMPTER_POLISH', 'IDEAS']).default('PROOFREAD'),
  left: compareSideSchema,
  right: compareSideSchema,
  consentConfirmed: z.literal(true),
});

function parseFeedbackStore(raw: string | null): FeedbackStore {
  if (!raw) return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? (parsed as FeedbackStore) : {};
  } catch {
    return {};
  }
}

function summarizeGroup(buckets: readonly FeedbackBucket[], keyFn: (bucket: FeedbackBucket) => string) {
  const map = new Map<string, { key: string; applied: number; edited: number; dismissed: number }>();
  for (const bucket of buckets) {
    const key = keyFn(bucket);
    const entry = map.get(key) ?? { key, applied: 0, edited: 0, dismissed: 0 };
    entry.applied += bucket.applied;
    entry.edited += bucket.edited;
    entry.dismissed += bucket.dismissed;
    map.set(key, entry);
  }
  return [...map.values()]
    .map(item => {
      const total = item.applied + item.edited + item.dismissed;
      return {
        ...item,
        total,
        acceptanceRate: total > 0 ? Math.round(((item.applied + item.edited) / total) * 100) : 0,
      };
    })
    .sort((left, right) => right.total - left.total || left.key.localeCompare(right.key));
}

function canReadMetrics(actor: AuthContext): boolean {
  return (
    actor.can('system.settings') ||
    actor.can('news.review') ||
    actor.can('news.approve') ||
    actor.can('programs.manage') ||
    actor.can('audit.view')
  );
}

function canCompareDomain(actor: AuthContext, domain: 'news' | 'programmes'): boolean {
  const stationId = actor.user.stationId ?? undefined;
  const mod = domain === 'news' ? 'editorialAi' : 'programmeAi';
  if (!moduleAllowed(actor, mod, stationId)) return false;
  return domain === 'news' ? actor.can('news.review') || actor.can('news.approve') : actor.can('programs.manage');
}

function parseGovernanceStore(raw: string | null): { prompts: PromptRecord[]; exemplars: EditorialExemplar[] } {
  if (!raw) return { prompts: [], exemplars: [] };
  const parsed = JSON.parse(raw) as { prompts?: PromptRecord[]; exemplars?: EditorialExemplar[] };
  return {
    prompts: Array.isArray(parsed.prompts) ? parsed.prompts : [],
    exemplars: Array.isArray(parsed.exemplars) ? parsed.exemplars : [],
  };
}

export function aiQualityAnalyticsRouter(db: NewsroomDatabase, baseConfig: AppConfig, rateLimiter: RequestHandler): Router {
  const router = Router();
  const guard: RequestHandler[] = [
    requireAuth,
    (_req, res, next) => {
      res.setHeader('Cache-Control', 'private, no-store');
      next();
    },
  ];

  router.post('/api/v1/ai/feedback', ...guard, (req, res) => {
    const parsed = feedbackInputSchema.safeParse(req.body);
    if (!parsed.success) throw new BusinessWriteError(400, 'بيانات التقييم غير صالحة.');
    db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
      if (!actor) throw new BusinessWriteError(401, 'انتهت الجلسة أو تغيّرت الصلاحية.');
      const store = parseFeedbackStore(db.lockMeta(FEEDBACK_STORE_KEY, '{}'));
      const model = parsed.data.model?.trim() || 'default';
      const stationId = actor.user.stationId || 'global';
      const bucketKey = `${parsed.data.feature}|${parsed.data.provider}|${model}|${stationId}`;
      const existing = store[bucketKey] ?? {
        feature: parsed.data.feature,
        provider: parsed.data.provider,
        model,
        stationId,
        applied: 0,
        edited: 0,
        dismissed: 0,
        updatedAt: Date.now(),
      };
      existing[parsed.data.outcome] += 1;
      existing.updatedAt = Date.now();
      store[bucketKey] = existing;
      const keys = Object.keys(store);
      if (keys.length > MAX_FEEDBACK_BUCKETS) {
        keys
          .filter(key => key !== bucketKey)
          .sort((left, right) => (store[left]?.updatedAt ?? 0) - (store[right]?.updatedAt ?? 0))
          .slice(0, keys.length - MAX_FEEDBACK_BUCKETS)
          .forEach(oldKey => {
            delete store[oldKey];
          });
      }
      db.setMeta(FEEDBACK_STORE_KEY, JSON.stringify(store));
    });
    res.json({ success: true });
  });

  router.get('/api/v1/ai/quality-metrics', ...guard, (req, res) => {
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      if (!actor) throw new BusinessWriteError(401, 'الجلسة غير صالحة.');
      if (!canReadMetrics(actor)) {
        throw new BusinessWriteError(403, 'لا تملك صلاحية الاطلاع على مؤشرات الجودة.');
      }
      const store = parseFeedbackStore(db.getMeta(FEEDBACK_STORE_KEY));
      const isGlobal = actor.can('system.settings') || !actor.user.stationId;
      const visible = Object.values(store).filter(bucket => isGlobal || bucket.stationId === actor.user.stationId);
      let applied = 0;
      let edited = 0;
      let dismissed = 0;
      for (const bucket of visible) {
        applied += bucket.applied;
        edited += bucket.edited;
        dismissed += bucket.dismissed;
      }
      const total = applied + edited + dismissed;
      return {
        totals: {
          applied,
          edited,
          dismissed,
          acceptanceRate: total > 0 ? Math.round(((applied + edited) / total) * 100) : 0,
        },
        byFeature: summarizeGroup(visible, bucket => bucket.feature),
        byProvider: summarizeGroup(visible, bucket => `${bucket.provider}/${bucket.model}`),
      };
    });
    res.json({ success: true, data });
  });

  router.post('/api/v1/ai-studio/governance/ab-compare', ...guard, rateLimiter, async (req, res, next) => {
    try {
      const parsed = abCompareSchema.safeParse(req.body);
      if (!parsed.success) throw new BusinessWriteError(400, 'بيانات مقارنة النماذج غير صالحة.');
      const { domain, exemplarId, mode, left, right } = parsed.data;
      const scope = domain === 'programmes' ? 'programmes' : 'newsroom';

      const prepared = db.transaction(() => {
        const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
        if (!actor) throw new BusinessWriteError(401, 'الجلسة غير صالحة.');
        const stationId = actor.user.stationId;
        const departmentId = actor.user.departmentId;
        if (!stationId || !departmentId || !canCompareDomain(actor, domain)) {
          throw new BusinessWriteError(403, 'لا تملك صلاحية تشغيل مقارنة النماذج لهذا النطاق.');
        }
        const store = parseGovernanceStore(db.getMeta(GOVERNANCE_STORE_KEY));
        const exemplar = store.exemplars.find(
          item => item.id === exemplarId &&
            item.domain === domain &&
            item.status === 'approved' &&
            item.scope.stationId === stationId &&
            item.scope.departmentId === departmentId,
        );
        if (!exemplar) throw new BusinessWriteError(404, 'المثال التحريري المعتمد غير متاح ضمن نطاقك.');

        const baseGuidance = buildEditorialStyleGuidance(db, actor, domain);
        const guidanceForSide = (side: z.infer<typeof compareSideSchema>) => {
          if (!side.promptKey) return baseGuidance.combined || undefined;
          const prompt = store.prompts.find(
            item => item.key === side.promptKey &&
              item.domain === domain &&
              item.scope.stationId === stationId &&
              item.scope.departmentId === departmentId,
          );
          const version = prompt?.versions.find(
            item => item.status === 'published' && (side.promptVersion ? item.number === side.promptVersion : item.number === prompt.activeVersion),
          );
          if (!version) throw new BusinessWriteError(404, 'نسخة التعليمة المنشورة غير متاحة.');
          const scopedText = `${version.title} (الإصدار ${version.number})\n${version.body.slice(0, 1400)}`;
          return [policyPrompt(baseGuidance.policy?.rules ?? []), baseGuidance.styleText ? `دليل الأسلوب المؤسسي\n${baseGuidance.styleText}` : '', scopedText]
            .filter(Boolean)
            .join('\n\n') || undefined;
        };

        const active = effectiveAiServiceConfig(db, baseConfig, false);
        if (!active.generationEnabled) throw new BusinessWriteError(503, 'خدمة التوليد معطّلة في إعدادات الخدمة.');
        const verifySide = (side: z.infer<typeof compareSideSchema>) => {
          if (!active.config.aiProviderEnabled[side.provider] || !aiAdapterHasDestination(active.config, side.provider)) {
            throw new BusinessWriteError(503, `المزوّد ${side.provider} معطّل أو غير مهيّأ.`);
          }
          const configuredProfile = active.config.aiCopilotVaultProfiles[side.provider];
          const pin = getCopilotVaultPin(db, side.provider, configuredProfile, scope);
          const managed = hasAiVaultSelection(db, side.provider, 'copilot');
          if ((configuredProfile || managed) && !pin) {
            throw new BusinessWriteError(503, `تعذّر التحقق من مرجع اتصال ${side.provider}.`);
          }
          if (!pin && !hasAiEnvironmentConnection(active.config, side.provider)) {
            throw new BusinessWriteError(503, `المزوّد ${side.provider} غير مرتبط بمفتاح صالح.`);
          }
          return pin;
        };

        const leftPin = verifySide(left);
        const rightPin = verifySide(right);
        return {
          actor,
          stationId,
          departmentId,
          exemplar,
          active,
          leftGuidance: guidanceForSide(left),
          policyRevision: baseGuidance.policy?.revision,
          rightGuidance: guidanceForSide(right),
          leftPin,
          rightPin,
        };
      });

      const runSide = async (
        side: z.infer<typeof compareSideSchema>,
        pin: ReturnType<typeof getCopilotVaultPin>,
        editorialGuidance: string | undefined,
      ) => {
        const reqKey = `${Date.now()}.${randomUUID()}`;
        if (!isCopilotRequestKey(reqKey)) throw new BusinessWriteError(500, 'تعذّر توليد معرّف المحاولة.');
        const identity = {
          actorId: prepared.actor.user.id,
          stationId: prepared.stationId,
          departmentId: prepared.departmentId,
          provider: side.provider,
          modelId: side.model,
          feature: mode,
        };
        const attempt = side.provider === 'ollama'
          ? prepareLocalAiAttemptRuntime(db, prepared.active.config, identity)
          : prepareAiAttemptRuntime(db, prepared.active.config, identity);

        const count = db.transaction(() => attempt.take(prepared.actor.user.role, {
          requestKey: reqKey,
          scope: { stationId: prepared.stationId, departmentId: prepared.departmentId, feature: mode },
          reauthorize: () => {
            const fresh = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
            return fresh && canCompareDomain(fresh, domain) ? fresh.user.role : undefined;
          },
        }));
        if (!count.allowed) {
          if (count.budget.blocked === 'unverified-cost' || count.budget.blocked === 'unverified-ledger') {
            throw new BusinessWriteError(503, 'تعذّر ضمان سقف التكلفة أو رصيد الاستخدام.');
          }
          throw new BusinessWriteError(429, 'تم بلوغ الحد المسموح لطلبات الذكاء الاصطناعي.');
        }

        const authorizeActor = (): AuthContext | undefined => {
          const fresh = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
          if (prepared.policyRevision !== undefined &&
              activeStationPolicy(db, prepared.stationId, domain, true).revision !== prepared.policyRevision) return;
          return fresh && fresh.user.stationId === prepared.stationId && fresh.user.departmentId === prepared.departmentId &&
            canCompareDomain(fresh, domain) ? fresh : undefined;
        };

        const startedAt = Date.now();
        const result = await withAiAttemptSettlement(attempt.accounting, () =>
          runCopilot(
            prepared.active.config,
            {
              mode,
              provider: side.provider,
              title: prepared.exemplar.title,
              content: prepared.exemplar.material,
            },
            pin ? start => {
              let blockedByCost = false;
              const outcome = dispatchVaultCopilot(db, pin, authorizeActor, secret => {
                if (!attempt.canDispatchMonetary()) {
                  blockedByCost = true;
                  throw new BusinessWriteError(503, 'تعذّر التحقق من سقف التكلفة قبل الإرسال.');
                }
                attempt.accounting?.markDispatched();
                return start(secret);
              });
              if (blockedByCost) throw new BusinessWriteError(503, 'تعذّر التحقق من سقف التكلفة قبل الإرسال.');
              if (outcome.kind === 'forbidden') throw new BusinessWriteError(403, 'تغيّرت صلاحية المقارنة.');
              if (outcome.kind === 'stale' || outcome.kind === 'unavailable') {
                throw new BusinessWriteError(409, 'تغيّر مرجع المزوّد أثناء المقارنة.');
              }
              return outcome.response;
            } : undefined,
            {
              dispatchEnvironment: start => db.transaction(() => {
                if (!authorizeActor()) throw new BusinessWriteError(403, 'تغيّرت صلاحية الجلسة.');
                if (!lockUnmanagedCopilotCredential(db, side.provider)) {
                  throw new BusinessWriteError(409, 'تغيّر مرجع اتصال المزوّد.');
                }
                if (side.provider !== 'ollama' && !attempt.canDispatchMonetary()) {
                  throw new BusinessWriteError(503, 'تعذّر ضمان سقف التكلفة قبل الإرسال.');
                }
                attempt.accounting?.markDispatched();
                const response = start(prepared.active.config[side.provider].apiKey ?? '');
                void response.catch(() => {});
                return { response };
              }).response,
              routedModel: side.model,
              observeUsage: attempt.accounting?.observe,
              managedCredential: !!pin,
              editorialGuidance,
            },
          ),
        );
        return {
          provider: side.provider,
          model: side.model,
          latencyMs: Date.now() - startedAt,
          result,
        };
      };

      const [leftResult, rightResult] = await Promise.all([
        runSide(left, prepared.leftPin, prepared.leftGuidance),
        runSide(right, prepared.rightPin, prepared.rightGuidance),
      ]);

      db.transaction(() => {
        recordAuditEntry(
          db,
          prepared.actor.user,
          'AI_QUALITY_AB_COMPARE',
          'aiStudioQualityReview',
          exemplarId,
          'INFO',
          `domain=${domain} mode=${mode} left=${left.provider}/${left.model} right=${right.provider}/${right.model}`,
          req.ip,
        );
      });

      res.json({
        success: true,
        data: {
          exemplarId,
          domain,
          mode,
          left: leftResult,
          right: rightResult,
        },
      });
    } catch (err) {
      if (err instanceof CopilotConnectorError) {
        next(new BusinessWriteError(502, copilotProviderNotice(err) ?? 'تعذّر إكمال المقارنة من أحد المزوّدين. حاول مجددًا.'));
        return;
      }
      next(err);
    }
  });

  return router;
}
