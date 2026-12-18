import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { currentBusinessActor, requirePermission, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { createRateLimiter } from './rateLimit';
import { readXSource, writeXSourceSettings, xSourceSettings, xSourceSettingsInput } from './xSource';

const path = '/api/v1/admin/sources/x-settings';
const testInput = z.strictObject({ url: z.string().trim().min(1).max(250) });

export function xSourceAdminRouter(db: NewsroomDatabase, audit?: (actor: AuthContext['user'], ip?: string) => void) {
  const router = Router();
  const noStore: RequestHandler = (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    res.set('Referrer-Policy', 'no-referrer');
    next();
  };
  const access = [noStore, requirePermission('system.settings')];
  const limit = createRateLimiter({ windowMs: 60_000, max: 6, key: req => req.auth?.user.id || req.ip || 'source-x',
    message: 'تم تجاوز حد طلبات ربط X. أعد المحاولة بعد دقيقة.' });
  const readAdmin = (initial: AuthContext, hold = false) => {
    const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, hold);
    return actor?.can('system.settings') && (actor.user.role === 'ADMIN' || actor.user.role === 'SUPER_ADMIN') ? actor : null;
  };
  const forbidden = 'لا تملك صلاحية إدارة ربط X.';
  const unavailable = 'يتطلب حفظ ربط X تفعيل تشفير أسرار مدار.';
  router.get(path, ...access, (req, res) => {
    if (!readAdmin(req.auth!)) return res.status(403).json({ error: forbidden });
    return res.json({ data: xSourceSettings(db) });
  });
  router.put(path, ...access, limit, (req, res) => {
    if (!req.is('application/json') || Object.keys(req.query).length) return res.status(400).json({ error: 'طلب إعداد X غير صالح.' });
    const input = xSourceSettingsInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'أدخل رمز Bearer صالحًا من لوحة مطوري X.' });
    const result = db.transaction(() => {
      const actor = readAdmin(req.auth!, true);
      if (!actor) return { status: 403, error: forbidden };
      const saved = writeXSourceSettings(db, input.data);
      if (saved === 'unavailable') return { status: 503, error: unavailable };
      if (saved === 'changed') return { status: 409, error: 'تغيّر إعداد الربط. حدّث الحالة ثم أعد المحاولة.' };
      audit?.(actor.user, req.ip);
      return { status: 200, data: xSourceSettings(db) };
    });
    if (result.status !== 200) return res.status(result.status).json({ error: result.error });
    return res.json({ data: result.data });
  });
  router.post(path + '/test', ...access, limit, async (req, res) => {
    if (!req.is('application/json') || Object.keys(req.query).length) return res.status(400).json({ error: 'طلب اختبار X غير صالح.' });
    const input = testInput.safeParse(req.body);
    if (!input.success) return res.status(400).json({ error: 'أدخل رابط حساب عام صالحًا على X.' });
    if (!readAdmin(req.auth!)) return res.status(403).json({ error: forbidden });
    try {
      // Do not ingest, enable polling, or share the credential in the response.
      const sample = await readXSource(input.data.url, db);
      if (!readAdmin(req.auth!)) return res.status(403).json({ error: forbidden });
      return res.json({ data: { title: sample.title, itemCount: sample.items.length } });
    } catch (error) {
      // readXSource produces bounded application errors and never forwards upstream bodies.
      return res.status(422).json({ error: error instanceof Error ? error.message : 'تعذّر اختبار ربط X.' });
    }
  });
  return router;
}
