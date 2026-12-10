import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { z } from 'zod';
import { currentBusinessActor, requireAuth, requirePermission, type AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import {
  consumeGoogleAccount, disconnectGoogleAccount, exchangeGoogleAccount, finishGoogleAccount, googleAccountStatus,
  googleAiCallbackPath, googleAiSettings, googleAiSettingsInput, setGoogleAiSettings, startGoogleAccount,
} from './googleAiConnection';
import { createRateLimiter } from './rateLimit';

export function googleAiRouter(
  db: NewsroomDatabase,
  config: AppConfig,
  mayUse: (auth: AuthContext, workspace?: 'newsroom' | 'programmes') => boolean,
  auditSettings: (actor: AuthContext['user'], ip: string | undefined) => void,
) {
  const router = Router();
  const settingsPath = '/api/v1/admin/ai/google/settings';
  const accountPath = '/api/v1/ai/google/account';
  const noStore: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  };
  const limit = createRateLimiter({ windowMs: 60_000, max: 10, key: req => req.auth?.user.id || req.ip || 'google-ai',
    message: 'حاول إدارة ربط Google بعد دقيقة.' });
  const admin = [noStore, requirePermission('system.settings')];
  const reviewTtlMs = 2 * 60_000;
  const reviewKey = randomBytes(32);
  const consumedReviews = new Map<string, number>();
  const previewInput = googleAiSettingsInput.omit({ clientSecret: true }).extend({ replaceSecret: z.boolean() });
  const applyInput = googleAiSettingsInput.extend({
    replaceSecret: z.boolean(),
    review: z.strictObject({ expiresAt: z.int().positive(), nonce: z.string().regex(/^[a-f0-9]{32}$/), proof: z.string().regex(/^[a-f0-9]{64}$/) }),
  });
  const readAdmin = (initial: AuthContext, hold = false) => {
    const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, hold);
    return actor?.can('system.settings') && (actor.user.role === 'SUPER_ADMIN' || actor.user.role === 'ADMIN') &&
      actor.user.id === initial.user.id && actor.sessionId === initial.sessionId ? actor : undefined;
  };
  const reviewFingerprint = (input: z.infer<typeof previewInput>) => createHash('sha256').update(JSON.stringify([
    'google-ai-settings-review-v1', input.projectId, input.clientId, input.model, input.enabled,
    input.expectedRevision, input.replaceSecret,
  ])).digest('hex');
  const signReview = (actor: AuthContext, input: z.infer<typeof previewInput>, nonce: string, expiresAt: number) =>
    createHmac('sha256', reviewKey).update(JSON.stringify([
      db.dbId, actor.sessionId, actor.user.id, actor.user.role, actor.user.stationId ?? null, actor.user.departmentId ?? null,
      reviewFingerprint(input), nonce, expiresAt,
    ])).digest('hex');
  const reviewFailure = (res: Response, status: number, code: string, error: string) => res.status(status).json({ success: false, code, error });
  const settingsRequest = (req: import('express').Request) => req.is('application/json') && Object.keys(req.query).length === 0;
  const cleanConsumedReviews = (now: number) => {
    for (const [proof, expiry] of consumedReviews) if (expiry <= now) consumedReviews.delete(proof);
  };
  router.get(settingsPath, ...admin, (req, res) => {
    if (!readAdmin(req.auth!)) return res.status(403).json({ error: 'لا تملك صلاحية ضبط حسابات مزوّدي الذكاء الاصطناعي.' });
    return res.json(googleAiSettings(db, config));
  });
  router.post(settingsPath + '/review', ...admin, limit, (req, res) => {
    if (!settingsRequest(req)) return reviewFailure(res, 400, 'AI_GOOGLE_SETTINGS_INVALID', 'أرسل المراجعة بصيغة JSON ومن دون معاملات إضافية.');
    const input = previewInput.safeParse(req.body);
    if (!input.success) return reviewFailure(res, 400, 'AI_GOOGLE_SETTINGS_INVALID', 'راجع بيانات مشروع Google وعميل OAuth ونموذج Gemini.');
    const result = db.transaction(() => {
      const actor = readAdmin(req.auth!, true);
      if (!actor) return { kind: 'forbidden' as const };
      const current = googleAiSettings(db, config);
      if (!current.canSave) return { kind: 'unavailable' as const };
      if (current.revision !== input.data.expectedRevision) return { kind: 'changed' as const };
      if ((!current.hasSecret || current.clientId !== input.data.clientId) && !input.data.replaceSecret) return { kind: 'missing-secret' as const };
      cleanConsumedReviews(Date.now());
      if (consumedReviews.size >= 5000) return { kind: 'capacity' as const };
      const nonce = randomBytes(16).toString('hex');
      const expiresAt = Date.now() + reviewTtlMs;
      return { kind: 'ready' as const, data: {
        projectId: input.data.projectId, clientId: input.data.clientId, model: input.data.model,
        enabled: input.data.enabled, expectedRevision: input.data.expectedRevision, replaceSecret: input.data.replaceSecret,
        review: { expiresAt, nonce, proof: signReview(actor, input.data, nonce, expiresAt) },
      } };
    });
    if (result.kind === 'forbidden') return reviewFailure(res, 403, 'FORBIDDEN', 'تغيّرت صلاحية إدارة ربط Google.');
    if (result.kind === 'unavailable') return reviewFailure(res, 503, 'AI_GOOGLE_SETTINGS_UNAVAILABLE', 'يلزم عنوان HTTPS وتشفير أسرار الخادم.');
    if (result.kind === 'changed') return reviewFailure(res, 409, 'AI_GOOGLE_SETTINGS_CHANGED', 'تغيّر إعداد الربط. حدّث الإعدادات وأعد المراجعة.');
    if (result.kind === 'missing-secret') return reviewFailure(res, 400, 'AI_GOOGLE_SECRET_REQUIRED', 'أدخل سر عميل Google الجديد.');
    if (result.kind === 'capacity') return reviewFailure(res, 503, 'AI_GOOGLE_SETTINGS_REVIEW_BUSY', 'تعذّر إنشاء مراجعة الآن. أعد المحاولة لاحقًا.');
    return res.json({ success: true, data: result.data });
  });
  router.put(settingsPath, ...admin, limit, (req, res) => {
    if (!settingsRequest(req)) return reviewFailure(res, 400, 'AI_GOOGLE_SETTINGS_INVALID', 'أرسل التأكيد بصيغة JSON ومن دون معاملات إضافية.');
    if (!readAdmin(req.auth!)) return res.status(403).json({ success: false, code: 'FORBIDDEN', error: 'لا تملك صلاحية ضبط حسابات مزوّدي الذكاء الاصطناعي.' });
    if (Object.keys(req.query).length || !applyInput.safeParse(req.body).success) {
      return reviewFailure(res, 409, 'AI_GOOGLE_SETTINGS_REVIEW_REQUIRED', 'راجع التغييرات ثم أكد الحفظ من شاشة المراجعة.');
    }
    const input = applyInput.parse(req.body);
    if (input.replaceSecret !== !!input.clientSecret) return reviewFailure(res, 409, 'AI_GOOGLE_SETTINGS_REVIEW_INVALID', 'تغيّر حقل السر بعد المراجعة. أعد فتح المراجعة.');
    const { review } = input;
    const preview = { projectId: input.projectId, clientId: input.clientId, model: input.model,
      enabled: input.enabled, expectedRevision: input.expectedRevision, replaceSecret: input.replaceSecret };
    const result = db.transaction(() => {
      const actor = readAdmin(req.auth!, true);
      if (!actor) return { kind: 'forbidden' as const };
      const now = Date.now();
      cleanConsumedReviews(now);
      if (review.expiresAt <= now || review.expiresAt > now + reviewTtlMs || consumedReviews.has(review.proof)) {
        return { kind: 'review-invalid' as const };
      }
      const expected = signReview(actor, preview, review.nonce, review.expiresAt);
      if (!timingSafeEqual(Buffer.from(review.proof, 'hex'), Buffer.from(expected, 'hex'))) return { kind: 'review-invalid' as const };
      consumedReviews.set(review.proof, review.expiresAt);
      const { review: _review, replaceSecret: _replaceSecret, ...settings } = input;
      const changed = setGoogleAiSettings(db, config, settings);
      if (changed === 'saved') auditSettings(actor.user, req.ip);
      return { kind: changed } as const;
    });
    if (result.kind === 'forbidden') return reviewFailure(res, 403, 'FORBIDDEN', 'تغيّرت صلاحية إدارة ربط Google.');
    if (result.kind === 'unavailable') return reviewFailure(res, 503, 'AI_GOOGLE_SETTINGS_UNAVAILABLE', 'يلزم عنوان HTTPS وتشفير أسرار الخادم.');
    if (result.kind === 'changed') return reviewFailure(res, 409, 'AI_GOOGLE_SETTINGS_CHANGED', 'تغيّر إعداد الربط. حدّث الإعدادات وأعد المراجعة.');
    if (result.kind === 'missing-secret') return reviewFailure(res, 400, 'AI_GOOGLE_SECRET_REQUIRED', 'أدخل سر عميل Google الجديد.');
    if (result.kind === 'review-invalid') return reviewFailure(res, 409, 'AI_GOOGLE_SETTINGS_REVIEW_INVALID', 'انتهت المراجعة أو استُخدمت. افتح مراجعة جديدة.');
    return res.json(googleAiSettings(db, config));
  });

  router.get(accountPath, noStore, requireAuth, (req, res) => {
    const auth = req.auth!;
    return res.json(googleAccountStatus(db, config, auth.user.id));
  });
  router.post(accountPath, noStore, requireAuth, limit, (req, res) => {
    const workspace = z.enum(['newsroom', 'programmes']).safeParse(req.body?.workspace);
    if (!workspace.success) return res.status(400).json({ error: 'اختر مساحة المساعد.' });
    const auth = req.auth!;
    const url = db.transaction(() => {
      const current = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId }, true);
      if (!current || !mayUse(current, workspace.data)) return undefined;
      return startGoogleAccount(db, config, auth.user.id, auth.sessionId, workspace.data);
    });
    if (url === undefined) return res.status(403).json({ error: 'لا تملك صلاحية استخدام المساعد في هذه المساحة.' });
    if (!url) return res.status(503).json({ error: 'لم يفعّل مدير النظام ربط Google.' });
    return res.json({ url });
  });
  router.delete(accountPath, noStore, requireAuth, limit, (req, res) => {
    const auth = req.auth!;
    const disconnected = db.transaction(() => {
      if (!currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId }, true)) return false;
      disconnectGoogleAccount(db, config, auth.user.id);
      return true;
    });
    if (!disconnected) return res.status(403).json({ error: 'انتهت صلاحية الجلسة.' });
    return res.json({ connected: false });
  });

  router.get(googleAiCallbackPath, noStore, requireAuth, limit, async (req, res) => {
    const auth = req.auth!;
    const actor = { userId: auth.user.id, sessionId: auth.sessionId };
    const state = z.string().regex(/^[\w-]{43}$/).safeParse(req.query.state);
    const code = z.string().min(1).max(4096).safeParse(req.query.code);
    let page = '/news-preparation';
    const done = (ok: boolean) => res.redirect(303, page + '?googleAi=' + (ok ? 'linked' : 'failed'));
    if (!state.success) return done(false);
    try {
      const proof = db.transaction(() => {
        const current = currentBusinessActor(db, actor, true);
        if (!current || !mayUse(current)) return null;
        return consumeGoogleAccount(db, config, actor.userId, actor.sessionId, state.data, code.success);
      });
      if (!proof || !code.success) return done(false);
      const { workspace } = proof.pending;
      if (workspace === 'programmes') page = '/programmes-preparation';
      const refreshToken = await exchangeGoogleAccount(proof, code.data);
      return done(db.transaction(() => {
        const current = currentBusinessActor(db, actor, true);
        return !!current && mayUse(current, workspace) && finishGoogleAccount(db, config, actor.userId, proof, refreshToken);
      }));
    } catch { return done(false); }
  });
  return router;
}
