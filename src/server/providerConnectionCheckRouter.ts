import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { checkOpenAiConnection, disabledProviderProbe, providerProbePolicy } from './aiProviderConnectionCheck';
import { dispatchVaultLookup, getAiVaultPin, hasAiVaultSelection, matchesCopilotVaultPin, type CopilotVaultPin } from './aiCredentialVault';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import type { AiProvider, AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { createRateLimiter } from './rateLimit';

const reviewTtl = 120_000;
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
  if (!profileId) return provider === 'openai' && config.openai.apiKey ? 'available' as const : 'not-configured' as const;
  return 'not-configured' as const;
}

export function providerConnectionCheckStatus(db: NewsroomDatabase, config: AppConfig) {
  return {
    openAiConnectionCheck: availability(db, config, 'openai'),
    ...(config.openAiConnectionCheckEnabled && (config.aiCopilotVaultProfiles.openai||hasAiVaultSelection(db,'openai','provider-check')) && { openAiConnectionCheckReviewRequired: true }),
    ...(config.geminiConnectionCheckEnabled && { geminiConnectionCheck: availability(db, config, 'gemini') }),
    ...(config.openRouterConnectionCheckEnabled && { openRouterConnectionCheck: availability(db, config, 'openrouter') }),
  };
}

export function providerConnectionCheckRouter(db: NewsroomDatabase, config: AppConfig, provider: AiProvider, resolveConfig = () => config) {
  const router = Router();
  const path = '/api/v1/admin/ai/providers/' + provider + '/check';
  const profileId = config.aiCopilotVaultProfiles[provider];
  const currentPolicy = () => providerProbePolicy(resolveConfig(), provider);
  const managed = (policy = currentPolicy()) => policy.enabled && (!!profileId || hasAiVaultSelection(db,provider,'provider-check'));
  const proofKey = randomBytes(32);
  const consumed = new Map<string, number>();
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

  function sign(actor: AuthContext, pin: CopilotVaultPin, nonce: string, expiresAt: number, policy: ReturnType<typeof providerProbePolicy>) {
    return createHmac('sha256', proofKey).update(JSON.stringify([
      'madar-vault-provider-probe-v1', provider, policy.capability, actor.sessionId, actor.user.id, actor.user.role,
      actor.user.stationId ?? null, actor.user.departmentId ?? null,
      pin.databaseId,pin.purpose,pin.scope,pin.profileId,pin.credentialRevision,pin.tombstoneFloor,policy.model??null,nonce,expiresAt,
    ])).digest('hex');
  }

  router.post(path + '-review', ...guard, limiter(provider + '-connection-check-review', 12), (req, res) => {
    const initial = req.auth!;
    if (!trustedBody(req) || !empty.safeParse(req.body).success) return fail(res, 'AI_PROVIDER_CHECK_INVALID');
    const policy = currentPolicy();
    if (!managed(policy) || !policy.canProbe) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    try {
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
    const body = managed() ? confirmation.safeParse(req.body) : empty.safeParse(req.body);
    if (!trustedBody(req)) return fail(res, 'AI_PROVIDER_CHECK_INVALID');
    if (!body.success) return fail(res, managed() && empty.safeParse(req.body).success
      ? 'AI_PROVIDER_CHECK_REVIEW_REQUIRED' : 'AI_PROVIDER_CHECK_INVALID');
    next();
  }, limiter(provider + '-connection-check', 8), async (req, res) => {
    const activeConfig = resolveConfig();
    const policy = providerProbePolicy(activeConfig, provider);
    if (!managed(policy)) {
      if (!empty.safeParse(req.body).success) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      const check = provider === 'openai' ? await checkOpenAiConnection(activeConfig) :
        disabledProviderProbe(provider, policy.capability, policy.enabled);
      return res.json({ success: true, check });
    }
    const initial = req.auth!;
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
      const lookup = dispatchVaultLookup(db, provider, pin, () => {
        const freshPolicy = currentPolicy();
        if (Date.now() >= review.expiresAt || !freshPolicy.enabled || freshPolicy.model !== policy.model) { expired = true; return; }
        return currentAdmin(initial, true);
      }, policy.lookup);
      if (expired || lookup.kind === 'stale') return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      if (lookup.kind === 'forbidden') return fail(res, 'FORBIDDEN');
      if (lookup.kind !== 'started') return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');

      const check = await lookup.response;
      const latest = db.transaction(() => ({
        actor: currentAdmin(initial, true), pin: matchesCopilotVaultPin(db, pin),
      }));
      if (!latest.actor) return fail(res, 'FORBIDDEN');
      const freshPolicy = currentPolicy();
      if (!latest.pin || !freshPolicy.enabled || freshPolicy.model !== policy.model) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      return res.json({ success: true, check });
    } catch {
      return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    }
  });

  return router;
}
