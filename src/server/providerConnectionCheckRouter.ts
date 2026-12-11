import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { readOpenRouterCredits } from './aiOpenRouterCredits';
import { disabledProviderProbe, environmentProviderCheckKey, providerProbePolicy } from './aiProviderConnectionCheck';
import { modelDirectoryResult, readProviderModelDirectory } from './aiProviderModelDirectory';
import { dispatchVaultLookup, getAiVaultPin, hasAiVaultSelection, matchesCopilotVaultPin, type CopilotVaultPin } from './aiCredentialVault';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import type { AiProvider, AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { createRateLimiter } from './rateLimit';

const reviewTtl = 120_000;
const modelDirectoryTtl = 60_000;
const confirmation = z.strictObject({
  review: z.strictObject({
    expiresAt: z.int().positive(),
    nonce: z.string().regex(/^[a-f0-9]{32}$/),
    proof: z.string().regex(/^[a-f0-9]{64}$/),
  }),
});

const errors = {
  FORBIDDEN: [403, 'لا تملك صلاحية فحص اتصال المزوّد.'],
  AI_PROVIDER_CHECK_INVALID: [400, 'بيانات فحص الاتصال غير صالحة.'],
  AI_PROVIDER_CHECK_REVIEW_REQUIRED: [409, 'راجع المرجع المحدّد قبل الفحص.'],
  AI_PROVIDER_CHECK_REVIEW_INVALID: [409, 'انتهت المراجعة أو تغيّر المرجع. افتح مراجعة جديدة.'],
  AI_PROVIDER_CHECK_UNAVAILABLE: [503, 'تعذّر التحقق من مرجع المزوّد المحدّد.'],
} as const;

function fail(res: Response, code: keyof typeof errors) {
  const [status, error] = errors[code];
  return res.status(status).json({ success: false, code, error });
}

function trustedBody(req: Request) {
  const hasBody = req.get('transfer-encoding') !== undefined || Number(req.get('content-length') || 0) > 0;
  return Object.keys(req.query).length === 0 && (!hasBody || !!req.is('application/json'));
}

const empty = z.strictObject({});

function allowed(auth: AuthContext) {
  return auth.user.isActive !== false && !auth.user.deletedAt &&
    (auth.user.role === 'ADMIN' || auth.user.role === 'SUPER_ADMIN') && auth.can('system.settings');
}

function availability(db: NewsroomDatabase, config: AppConfig, provider: AiProvider) {
  const policy = providerProbePolicy(config, provider);
  if (!policy.enabled) return 'disabled' as const;
  const profileId = config.aiCopilotVaultProfiles[provider];
  // Provider probes use only a provider-check/system-admin reference. The legacy
  // copilot profile env setting is not a probe grant; without a managed profile,
  // the existing server-environment API-key check remains available below.
  if(policy.canProbe&&getAiVaultPin(db,provider,'provider-check','system-admin',profileId))return 'available' as const;
  if(profileId||hasAiVaultSelection(db,provider,'provider-check'))return 'credential-unavailable' as const;
  return environmentProviderCheckKey(config, provider) ? 'available' as const : 'not-configured' as const;
}

export function providerConnectionCheckStatus(db: NewsroomDatabase, config: AppConfig) {
  return {
    openAiConnectionCheck: availability(db, config, 'openai'),
    ...(config.openAiConnectionCheckEnabled && (config.aiCopilotVaultProfiles.openai||hasAiVaultSelection(db,'openai','provider-check')) && { openAiConnectionCheckReviewRequired: true }),
    ...(config.geminiConnectionCheckEnabled && {
      geminiConnectionCheck: availability(db, config, 'gemini'),
      ...((config.aiCopilotVaultProfiles.gemini || hasAiVaultSelection(db, 'gemini', 'provider-check')) &&
        { geminiConnectionCheckReviewRequired: true }),
    }),
    ...(config.openRouterConnectionCheckEnabled && {
      openRouterConnectionCheck: availability(db, config, 'openrouter'),
      ...((config.aiCopilotVaultProfiles.openrouter || hasAiVaultSelection(db, 'openrouter', 'provider-check')) &&
        { openRouterConnectionCheckReviewRequired: true }),
    }),
    ...(config.anthropicConnectionCheckEnabled && {
      anthropicConnectionCheck: availability(db, config, 'anthropic'),
      ...((config.aiCopilotVaultProfiles.anthropic || hasAiVaultSelection(db, 'anthropic', 'provider-check')) &&
        { anthropicConnectionCheckReviewRequired: true }),
    }),
    ...(config.deepSeekConnectionCheckEnabled && {
      deepSeekConnectionCheck: availability(db, config, 'deepseek'),
      ...((config.aiCopilotVaultProfiles.deepseek || hasAiVaultSelection(db, 'deepseek', 'provider-check')) &&
        { deepSeekConnectionCheckReviewRequired: true }),
    }),
  };
}

export function providerConnectionCheckRouter(db: NewsroomDatabase, config: AppConfig, provider: AiProvider, resolveConfig = () => config) {
  return providerMetadataRouter(db, config, provider, resolveConfig, 'check');
}

export function providerModelDirectoryRouter(db: NewsroomDatabase, config: AppConfig, provider: AiProvider, resolveConfig = () => config) {
  return providerMetadataRouter(db, config, provider, resolveConfig, 'models');
}

export function openRouterCreditsRouter(db: NewsroomDatabase, config: AppConfig, resolveConfig = () => config) {
  return providerMetadataRouter(db, config, 'openrouter', resolveConfig, 'credits');
}

function providerMetadataRouter(db: NewsroomDatabase, config: AppConfig, provider: AiProvider,
  resolveConfig: () => AppConfig, operation: 'check' | 'models' | 'credits') {
  const router = Router();
  const path = '/api/v1/admin/ai/providers/' + provider + '/' + operation;
  const profileId = config.aiCopilotVaultProfiles[provider];
  const policyFor = (activeConfig: AppConfig) => {
    const policy = providerProbePolicy(activeConfig, provider);
    if (operation === 'check') return policy;
    return {
      ...policy, capability: operation === 'models' ? 'model-directory' as const : 'account-credits' as const,
      model: undefined, canProbe: true,
    };
  };
  const currentPolicy = () => policyFor(resolveConfig());
  const managed = (policy = currentPolicy()) => policy.enabled && (!!profileId || hasAiVaultSelection(db,provider,'provider-check'));
  const proofKey = randomBytes(32);
  const consumed = new Map<string, number>();
  let directoryCache: {
    credential: string; expiresAt: number; data: Awaited<ReturnType<typeof readProviderModelDirectory>>;
  } | undefined;

  async function listModels(secret: string, pin?: CopilotVaultPin) {
    const credential = pin ? JSON.stringify(pin) : createHash('sha256').update(secret).digest('hex');
    if (directoryCache?.credential === credential && directoryCache.expiresAt > Date.now()) return directoryCache.data;
    const data = await readProviderModelDirectory(provider, secret);
    if (data.state === 'available') directoryCache = { credential, expiresAt: Date.now() + modelDirectoryTtl, data };
    return data;
  }
  const guard: RequestHandler[] = [
    (_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); },
    requirePermission('system.settings'),
    (req, res, next) => { if (allowed(req.auth!)) next(); else fail(res, 'FORBIDDEN'); },
  ];
  const limiter = (key: string, max: number) => createRateLimiter({
    windowMs: 60_000, max, key: () => key, message: 'تم تجاوز حدّ فحص اتصال المزوّد، حاول بعد دقيقة',
  });

  function currentAdmin(initial: AuthContext, hold = false) {
    const session = db.getSession(initial.sessionId, hold);
    if (session?.userId !== initial.user.id || !(Date.parse(session.expiresAt) > Date.now())) return;
    const current = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId });
    if (current && allowed(current) && current.user.role === initial.user.role &&
        current.user.stationId === initial.user.stationId && current.user.departmentId === initial.user.departmentId) return current;
  }

  function readCurrent(initial: AuthContext) {
    return db.transaction(() => {
      const actor = currentAdmin(initial, true);
      return { actor, pin: actor && getAiVaultPin(db, provider, 'provider-check', 'system-admin', profileId) };
    });
  }

  function sign(actor: AuthContext, pin: CopilotVaultPin, nonce: string, expiresAt: number, policy: ReturnType<typeof policyFor>) {
    return createHmac('sha256', proofKey).update(JSON.stringify([
      'madar-vault-provider-probe-v1', operation, provider, policy.capability, actor.sessionId, actor.user.id, actor.user.role,
      actor.user.stationId ?? null, actor.user.departmentId ?? null,
      pin.databaseId,pin.purpose,pin.scope,pin.profileId,pin.credentialRevision,pin.tombstoneFloor,policy.model??null,nonce,expiresAt,
    ])).digest('hex');
  }

  router.post(path + '-review', ...guard, limiter(provider + '-' + operation + '-review', 12), (req, res) => {
    const initial = req.auth!;
    if (!trustedBody(req) || !empty.safeParse(req.body).success) return fail(res, 'AI_PROVIDER_CHECK_INVALID');
    const activeConfig = resolveConfig();
    const policy = policyFor(activeConfig);
    try {
      if (!managed(policy)) {
        if (operation !== 'models' || !policy.enabled || !environmentProviderCheckKey(activeConfig, provider)) {
          return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
        }
        if (!currentAdmin(initial)) return fail(res, 'FORBIDDEN');
        return res.json({ success: true, data: { provider, capability: policy.capability, profile: null, review: null } });
      }
      if (!policy.canProbe) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
      const { actor, pin } = readCurrent(initial);
      if (!actor) return fail(res, 'FORBIDDEN');
      if (!pin) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
      const nonce = randomBytes(16).toString('hex');
      const expiresAt = Date.now() + reviewTtl;
      return res.json({ success: true, data: {
        provider, capability: policy.capability, ...(policy.model && { model: policy.model }),
        profile: { id: pin.profileId, revision: pin.credentialRevision },
        review: { nonce, expiresAt, proof: sign(actor, pin, nonce, expiresAt, policy) },
      } });
    } catch {
      return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    }
  });

  router.post(path, ...guard, (req, res, next) => {
    if (!trustedBody(req)) return fail(res, 'AI_PROVIDER_CHECK_INVALID');
    const hasManagedReference = managed();
    if (operation === 'credits' && !hasManagedReference) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    const body = hasManagedReference ? confirmation.safeParse(req.body) : empty.safeParse(req.body);
    if (!body.success) return fail(res, hasManagedReference && empty.safeParse(req.body).success
      ? 'AI_PROVIDER_CHECK_REVIEW_REQUIRED' : 'AI_PROVIDER_CHECK_INVALID');
    next();
  }, limiter(provider + '-' + operation, 8), async (req, res) => {
    const activeConfig = resolveConfig();
    const policy = policyFor(activeConfig);
    const initial = req.auth!;
    if (!managed(policy)) {
      if (operation === 'credits') return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
      if (!empty.safeParse(req.body).success) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      const key = environmentProviderCheckKey(activeConfig, provider);
      if (operation === 'models') {
        if (!currentAdmin(initial)) return fail(res, 'FORBIDDEN');
        const data = policy.enabled && key ? await listModels(key) :
          modelDirectoryResult(provider, policy.enabled ? 'not-configured' : 'disabled');
        if (!currentAdmin(initial)) return fail(res, 'FORBIDDEN');
        if (managed() || currentPolicy().enabled !== policy.enabled ||
          environmentProviderCheckKey(resolveConfig(), provider) !== key) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
        return res.json({ success: true, data });
      }
      const checkPolicy = providerProbePolicy(activeConfig, provider);
      const check = checkPolicy.enabled && key ? await checkPolicy.lookup(key) :
        disabledProviderProbe(provider, checkPolicy.capability, checkPolicy.enabled);
      return res.json({ success: true, check });
    }
    const confirmed = confirmation.safeParse(req.body);
    if (!confirmed.success) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_REQUIRED');
    const { review } = confirmed.data;
    try {
      const { actor, pin } = readCurrent(initial);
      if (!actor) return fail(res, 'FORBIDDEN');
      if (!pin || !policy.canProbe) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');

      const now = Date.now();
      for (const [proof, expiry] of consumed) if (expiry <= now) consumed.delete(proof);
      if (review.expiresAt <= now || review.expiresAt > now + reviewTtl || consumed.has(review.proof)) {
        return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      }
      const expected = sign(actor, pin, review.nonce, review.expiresAt, policy);
      if (!timingSafeEqual(Buffer.from(review.proof, 'hex'), Buffer.from(expected, 'hex'))) {
        return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      }
      consumed.set(review.proof, review.expiresAt);
      let expired = false;
      const lookupMetadata = operation === 'models' ? (secret: string) => listModels(secret, pin) :
        operation === 'credits' ? readOpenRouterCredits : policy.lookup;
      type LookupResult = Awaited<ReturnType<typeof lookupMetadata>>;
      const lookup = dispatchVaultLookup<LookupResult>(db, provider, pin, () => {
        const freshPolicy = currentPolicy();
        if (Date.now() >= review.expiresAt || !freshPolicy.enabled || freshPolicy.model !== policy.model) { expired = true; return; }
        return currentAdmin(initial, true);
      }, lookupMetadata);
      if (expired || lookup.kind === 'stale') return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      if (lookup.kind === 'forbidden') return fail(res, 'FORBIDDEN');
      if (lookup.kind !== 'started') return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');

      const data = await lookup.response;
      const latest = db.transaction(() => ({
        actor: currentAdmin(initial, true), pin: matchesCopilotVaultPin(db, pin),
      }));
      if (!latest.actor) return fail(res, 'FORBIDDEN');
      const freshPolicy = currentPolicy();
      if (!latest.pin || !freshPolicy.enabled || freshPolicy.model !== policy.model) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      return res.json(operation === 'check' ? { success: true, check: data } : { success: true, data });
    } catch {
      return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    }
  });

  return router;
}
