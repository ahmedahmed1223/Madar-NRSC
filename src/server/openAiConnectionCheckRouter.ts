import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { checkOpenAiConnection, isOpenAiLookupModel, lookupOpenAiModel } from './aiProviderConnectionCheck';
import { dispatchOpenAiVaultLookup, getCopilotVaultPin, matchesCopilotVaultPin, type CopilotVaultPin } from './aiCredentialVault';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { createRateLimiter } from './rateLimit';

const path = '/api/v1/admin/ai/providers/openai/check';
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
  AI_PROVIDER_CHECK_UNAVAILABLE: [503, 'تعذّر التحقق من مرجع OpenAI المحدّد.'],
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

export function openAiConnectionCheckStatus(db: NewsroomDatabase, config: AppConfig) {
  if (!config.openAiConnectionCheckEnabled) return { openAiConnectionCheck: 'disabled' as const };
  const profileId = config.aiCopilotVaultProfiles.openai;
  if (!profileId) {
    return { openAiConnectionCheck: config.openai.apiKey ? 'available' as const : 'not-configured' as const };
  }
  const ready = isOpenAiLookupModel(config.openai.model) && getCopilotVaultPin(db, 'openai', profileId);
  return {
    openAiConnectionCheck: ready ? 'available' as const : 'credential-unavailable' as const,
    openAiConnectionCheckReviewRequired: true,
  };
}

export function openAiConnectionCheckRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  const profileId = config.aiCopilotVaultProfiles.openai;
  const model = config.openai.model;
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
      return { actor, pin: actor && getCopilotVaultPin(db, 'openai', profileId) };
    });
  }

  function sign(actor: AuthContext, pin: CopilotVaultPin, nonce: string, expiresAt: number) {
    return createHmac('sha256', proofKey).update(JSON.stringify([
      'madar-openai-vault-model-lookup-v1', actor.sessionId, actor.user.id, actor.user.role,
      actor.user.stationId ?? null, actor.user.departmentId ?? null,
      pin.databaseId, pin.profileId, pin.credentialRevision, pin.tombstoneFloor, model, nonce, expiresAt,
    ])).digest('hex');
  }

  router.post(path + '-review', ...guard, limiter('openai-connection-check-review', 12), (req, res) => {
    const initial = req.auth!;
    if (!trustedBody(req) || !empty.safeParse(req.body).success) return fail(res, 'AI_PROVIDER_CHECK_INVALID');
    if (!profileId || !config.openAiConnectionCheckEnabled || !isOpenAiLookupModel(model)) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    try {
      const { actor, pin } = readCurrent(initial);
      if (!actor) return fail(res, 'FORBIDDEN');
      if (!pin) return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
      const nonce = randomBytes(16).toString('hex');
      const expiresAt = Date.now() + reviewTtl;
      return res.json({ success: true, data: {
        provider: 'openai', capability: 'model-lookup', model,
        profile: { id: pin.profileId, revision: pin.credentialRevision },
        review: { nonce, expiresAt, proof: sign(actor, pin, nonce, expiresAt) },
      } });
    } catch {
      return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    }
  });

  router.post(path, ...guard, (req, res, next) => {
    // Preserve the empty-body legacy check when the vault or probe is disabled.
    const managed = profileId && config.openAiConnectionCheckEnabled;
    const body = managed ? confirmation.safeParse(req.body) : empty.safeParse(req.body);
    if (!trustedBody(req)) return fail(res, 'AI_PROVIDER_CHECK_INVALID');
    if (!body.success) return fail(res, managed && empty.safeParse(req.body).success
      ? 'AI_PROVIDER_CHECK_REVIEW_REQUIRED' : 'AI_PROVIDER_CHECK_INVALID');
    next();
  }, limiter('openai-connection-check', 8), async (req, res) => {
    if (!profileId || !config.openAiConnectionCheckEnabled) {
      return res.json({ success: true, check: await checkOpenAiConnection(config) });
    }
    const initial = req.auth!;
    const { review } = confirmation.parse(req.body);
    try {
      const { actor, pin } = readCurrent(initial);
      if (!actor) return fail(res, 'FORBIDDEN');
      if (!pin || !isOpenAiLookupModel(model)) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');

      const now = Date.now();
      for (const [proof, expiry] of consumed) if (expiry <= now) consumed.delete(proof);
      if (review.expiresAt <= now || review.expiresAt > now + reviewTtl || consumed.has(review.proof)) {
        return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      }
      const expected = sign(actor, pin, review.nonce, review.expiresAt);
      if (!timingSafeEqual(Buffer.from(review.proof, 'hex'), Buffer.from(expected, 'hex'))) {
        return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      }
      consumed.set(review.proof, review.expiresAt);
      let expired = false;
      const lookup = dispatchOpenAiVaultLookup(db, pin, () => {
        if (Date.now() >= review.expiresAt) { expired = true; return; }
        return currentAdmin(initial, true);
      }, secret => lookupOpenAiModel(model, secret));
      if (expired || lookup.kind === 'stale') return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      if (lookup.kind === 'forbidden') return fail(res, 'FORBIDDEN');
      if (lookup.kind !== 'started') return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');

      const check = await lookup.response;
      const latest = db.transaction(() => ({
        actor: currentAdmin(initial, true), pin: matchesCopilotVaultPin(db, pin),
      }));
      if (!latest.actor) return fail(res, 'FORBIDDEN');
      if (!latest.pin) return fail(res, 'AI_PROVIDER_CHECK_REVIEW_INVALID');
      return res.json({ success: true, check });
    } catch {
      return fail(res, 'AI_PROVIDER_CHECK_UNAVAILABLE');
    }
  });

  return router;
}
