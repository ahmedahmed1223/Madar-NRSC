import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { createRateLimiter } from './rateLimit';
import { checkTelegramSourceBot, telegramSourceSettings, updateTelegramSourceToken, validTelegramSourceToken } from './telegramSource';

export function telegramSourceAdminRouter(db: NewsroomDatabase, audit: (actor: AuthContext['user'], ip?: string) => void) {
  const router = Router();
  const path = '/api/v1/admin/sources/telegram-bot';
  const limit = createRateLimiter({windowMs: 60_000, max: 10, key: req => req.auth?.user.id || req.ip || 'source-bot',
    message: 'أعد محاولة ضبط الربط بعد دقيقة.'});
  const admin = (initial: AuthContext, hold = false) => {
    const actor = currentBusinessActor(db, {userId: initial.user.id, sessionId: initial.sessionId}, hold);
    return actor?.can('system.settings') && ['SUPER_ADMIN', 'ADMIN'].includes(actor.user.role) ? actor : null;
  };
  const guard: RequestHandler = (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    if (!req.auth || !admin(req.auth)) { res.status(403).json({error: 'ربط بوت المصادر متاح لمدير النظام فقط.'}); return; }
    if (Object.keys(req.query).length || (req.method !== 'GET' && !req.is('application/json'))) {
      res.status(400).json({error: 'أرسل البيانات في جسم الطلب فقط.'}); return;
    }
    next();
  };
  router.use(path, requirePermission('system.settings'), guard);
  router.get(path, (_req, res) => res.json({data: telegramSourceSettings(db)}));
  const input = z.strictObject({token: z.string().max(181).refine(validTelegramSourceToken), revision: z.uuid().nullable()});
  const invalid = {error: 'راجع رمز البوت، ثم أعد المحاولة.'};
  router.post(path + '/test', limit, async (req, res) => {
    if (!z.strictObject({}).safeParse(req.body).success) return res.status(400).json(invalid);
    try {
      const before = telegramSourceSettings(db);
      const identity = await checkTelegramSourceBot(db);
      if (!admin(req.auth!)) return res.status(403).json({error: 'تغيّرت صلاحية ضبط الربط.'});
      if (telegramSourceSettings(db).revision !== before.revision) return res.status(409).json({error: 'تغيّر الرمز أثناء الاختبار؛ أعد الاختبار.'});
      return res.json({data: identity});
    } catch (error) { return res.status(422).json({error: error instanceof Error ? error.message : 'تعذّر اختبار البوت'}); }
  });
  const apply = (auth: AuthContext, revision: string | null, token: string | null, ip?: string) => db.transaction(() => {
    const actor = admin(auth, true);
    if (!actor) return 'forbidden';
    const result = updateTelegramSourceToken(db, revision, token);
    if (result === 'ok') audit(actor.user, ip);
    return result;
  });
  const write: RequestHandler = async (req, res) => {
    const deleting = req.method === 'DELETE';
    const body = (deleting ? input.omit({token: true}) : input).safeParse(req.body);
    if (!body.success) {res.status(400).json(invalid); return;}
    if (!db.hasStoredSecretsEncryption()) {res.status(409).json({error: 'يجب إعداد مفتاح تشفير الخزنة قبل الحفظ.'}); return;}
    const {revision} = body.data;
    const token = deleting ? null : (body.data as z.infer<typeof input>).token;
    if (telegramSourceSettings(db).revision !== revision) {res.status(409).json({error: 'تغيّر الإعداد؛ أعد تحميله قبل الحفظ.'}); return;}
    if (token) {
      try { await checkTelegramSourceBot(db, token); }
      catch (error) {res.status(422).json({error: error instanceof Error ? error.message : 'تعذّر التحقق من البوت'}); return;}
    }
    const result = apply(req.auth!, revision, token, req.ip);
    if (result !== 'ok') {res.status(result === 'forbidden' ? 403 : 409).json({error: 'تغيّر الإعداد أو الصلاحية. أعد تحميل الشاشة.'}); return;}
    res.json({data: telegramSourceSettings(db)});
  };
  router.put(path, limit, write);
  router.delete(path, limit, write);
  return router;
}
