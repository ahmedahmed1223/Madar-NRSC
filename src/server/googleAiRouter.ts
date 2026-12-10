import { Router, type RequestHandler } from 'express';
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
  const readAdmin = (initial: AuthContext, hold = false) => {
    const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, hold);
    return actor?.can('system.settings') && (actor.user.role === 'SUPER_ADMIN' || actor.user.role === 'ADMIN');
  };
  router.get(settingsPath, ...admin, (req, res) => {
    if (!readAdmin(req.auth!)) return res.status(403).json({ error: 'لا تملك صلاحية ضبط حسابات مزوّدي الذكاء الاصطناعي.' });
    return res.json(googleAiSettings(db, config));
  });
  router.put(settingsPath, ...admin, limit, (req, res) => {
    const input = googleAiSettingsInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'راجع معرّف المشروع ومعرّف العميل واسم نموذج Gemini.' });
    const result = db.transaction(() => {
      if (!readAdmin(req.auth!, true)) return 'forbidden';
      const changed = setGoogleAiSettings(db, config, input.data);
      if (changed === 'saved') auditSettings(req.auth!.user, req.ip);
      return changed;
    });
    if (result === 'forbidden') return res.status(403).json({ error: 'تغيّرت صلاحية إدارة ربط Google.' });
    if (result === 'unavailable') return res.status(503).json({ error: 'يلزم عنوان HTTPS وتشفير أسرار الخادم.' });
    if (result === 'changed') return res.status(409).json({ error: 'تغيّر إعداد الربط. حدّث الإعدادات وأعد المحاولة.' });
    if (result === 'missing-secret') return res.status(400).json({ error: 'أدخل سر عميل Google الجديد.' });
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
