import { createHash, randomBytes } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { currentBusinessActor, requireAuth, requirePermission } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase } from './db';
import { requireModule } from './moduleAccess';
import { verifiedRundown } from './ografRundown';
import { createRateLimiter } from './rateLimit';

const digest = (token: string) => createHash('sha256').update(token).digest('hex');
const hex = z.string().regex(/^[a-f0-9]{64}$/);
const issue = z.strictObject({ version: z.int().positive(), snapshot: hex });
const redeem = z.strictObject({ token: hex });
const lifetimeMs = 90_000;
type Grant = z.infer<typeof issue> & {
  userId: string; sessionId: string; bulletinId: string; generation: number; expiresAt: number;
};

function trustedOrigin(appUrl: string | undefined) {
  if (!appUrl || !URL.canParse(appUrl)) return null;
  const url = new URL(appUrl);
  return url.protocol === 'https:' && !url.username && !url.password ? url : null;
}

export function ografHandoff(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  const origin = trustedOrigin(config.appUrl);
  const grants = new Map<string, Grant>();
  const allowed = (req: Request, browser: boolean) => {
    const source = req.get('Origin');
    return !!origin && req.secure && req.get('Host')?.toLowerCase() === origin.host &&
      ((!browser && source === undefined) || source === origin.origin);
  };
  const limited = createRateLimiter({ windowMs: 60_000, max: 15, key: req => req.auth!.user.id,
    message: 'طُلبت رموز كثيرة. انتظر دقيقة ثم حاول مجددًا.' });
  router.post('/bulletins/:id/ograf-handoff', requireAuth, requireModule('bulletins'), requireModule('media'),
    requirePermission('rundown.view'), requirePermission('media.view'), limited, async (req, res) => {
      res.set('Cache-Control', 'private, no-store');
      if (!allowed(req, true)) return res.status(403).json({ error: 'افتح مدار من عنوان المحطة المعتمد عبر HTTPS لإنشاء رمز التسليم.' });
      const parsed = issue.safeParse(req.body);
      if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success) {
        return res.status(400).json({ error: 'راجع رقم نسخة النشرة وبصمة الجرافيك.' });
      }
      const actor = req.auth!;
      const bulletinId = String(req.params.id);
      const result = await verifiedRundown(db, actor, bulletinId, { ...parsed.data, includeDocuments: '1' });
      if ('error' in result) return res.status(result.status).json({ error: result.error });
      if (!result.data.rundown.length) return res.status(409).json({ error: 'لا تحتوي النشرة على جرافيك معتمد ظاهر.' });
      const now = Date.now();
      // Only one outstanding code for this session and bulletin. No story data is retained.
      for (const [key, grant] of grants) {
        if (grant.expiresAt <= now || (grant.sessionId === actor.sessionId && grant.bulletinId === bulletinId)) grants.delete(key);
      }
      if (grants.size >= 512) return res.status(429).json({ error: 'بلغت عمليات التسليم الحدّ المتاح. أعد المحاولة بعد قليل.' });
      const token = randomBytes(32).toString('hex');
      const expiresAt = now + lifetimeMs;
      grants.set(digest(token), { ...parsed.data, sessionId: actor.sessionId, userId: actor.user.id,
        generation: db.generation, bulletinId, expiresAt });
      return res.status(201).json({ token, expiresAt: new Date(expiresAt).toISOString() });
    });

  router.post('/graphics-control/redeem', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!allowed(req, false)) return res.status(403).json({ error: 'عنوان خادم مدار غير معتمد للتسليم.' });
    const parsed = redeem.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success) {
      return res.status(400).json({ error: 'رمز التسليم غير صالح.' });
    }
    const key = digest(parsed.data.token);
    const grant = grants.get(key);
    // Take it synchronously, before any file I/O. A failed or interrupted read also consumes the grant.
    grants.delete(key);
    const expired = () => res.status(410).json({ error: 'انتهى رمز التسليم أو استُخدم. أنشئ رمزًا جديدًا من النشرة.' });
    if (!grant || grant.expiresAt <= Date.now() || grant.generation !== db.generation) return expired();
    const actor = currentBusinessActor(db, grant);
    if (!actor) return expired();
    const result = await verifiedRundown(db, actor, grant.bulletinId, {
      version: grant.version, snapshot: grant.snapshot, includeDocuments: '1',
    });
    if (grant.expiresAt <= Date.now() || grant.generation !== db.generation) return expired();
    if ('error' in result) return res.status(result.status).json({ error: result.error });
    return res.json(result.data);
  });
  return router;
}
