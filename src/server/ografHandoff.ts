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
const issue = z.strictObject({ version: z.int().positive(), snapshot: hex, follow: z.literal(true).optional() });
const redeem = z.strictObject({ token: hex });
const poll = redeem.extend({ snapshot: hex });
const lifetimeMs = 90_000;
const followLifetimeMs = 4 * 60 * 60_000;
type Grant = z.infer<typeof issue> & {
  userId: string; sessionId: string; bulletinId: string; generation: number; expiresAt: number;
  stationId?: string; departmentId?: string;
};
type Follow = Grant & { reading: boolean; nextRead: number };

function trustedOrigin(appUrl: string | undefined) {
  if (!appUrl || !URL.canParse(appUrl)) return null;
  const url = new URL(appUrl);
  return url.protocol === 'https:' && !url.username && !url.password ? url : null;
}

export function ografHandoff(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  const origin = trustedOrigin(config.appUrl);
  const grants = new Map<string, Grant>();
  const followers = new Map<string, Follow>();
  const redeeming = new Set<Grant>();
  function revoke(sessionId: string, bulletinId: string) {
    const matches = (g: Grant) => g.follow && g.sessionId === sessionId && g.bulletinId === bulletinId;
    let revoked = 0;
    for (const [key, g] of grants) if (matches(g)) { grants.delete(key); revoked++; }
    for (const g of redeeming) if (matches(g)) { redeeming.delete(g); revoked++; }
    for (const [key, g] of followers) if (matches(g)) { followers.delete(key); revoked++; }
    return revoked;
  }
  function resolveActor(g: Grant) {
    if (g.expiresAt <= Date.now() || g.generation !== db.generation) return null;
    const actor = currentBusinessActor(db, g);
    return actor && actor.user.stationId === g.stationId && actor.user.departmentId === g.departmentId ? actor : null;
  }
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
      const { version, snapshot, follow } = parsed.data;
      const result = await verifiedRundown(db, actor, bulletinId, { version, snapshot, includeDocuments: '1' });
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
      if (follow) revoke(actor.sessionId, bulletinId);
      grants.set(digest(token), { ...parsed.data, sessionId: actor.sessionId, userId: actor.user.id,
        stationId: actor.user.stationId, departmentId: actor.user.departmentId,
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
    if (!grant) return expired();
    const actor = resolveActor(grant);
    if (!actor) return expired();
    if (grant.follow) redeeming.add(grant);
    try {
      const result = await verifiedRundown(db, actor, grant.bulletinId, {
        version: grant.version, snapshot: grant.snapshot, includeDocuments: '1',
      });
      if (!resolveActor(grant) || (grant.follow && !redeeming.has(grant))) return expired();
      if ('error' in result) return res.status(result.status).json({ error: result.error });
      if (grant.follow) {
        const now = Date.now();
        for (const [key, g] of followers) if (g.expiresAt <= now || g.generation !== db.generation) followers.delete(key);
        if (followers.size >= 512) return res.status(429).json({ error: 'بلغت جلسات المتابعة الحدّ المتاح.' });
        const session = randomBytes(32).toString('hex');
        followers.set(digest(session), { ...grant, expiresAt: now + followLifetimeMs, reading: false, nextRead: 0 });
        res.set('X-Madar-Graphics-Session', session);
      }
      return res.json(result.data);
    } finally { redeeming.delete(grant); }
  });

  // The only station and bulletin identifiers come from the original one-use grant.
  router.post('/graphics-control/follow', async (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!allowed(req, false)) return res.sendStatus(403);
    const parsed = poll.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success) return res.sendStatus(400);
    const key = digest(parsed.data.token);
    const g = followers.get(key);
    const end = (status: number) => { followers.delete(key); return res.sendStatus(status); };
    if (!g) return res.sendStatus(410);
    const actor = resolveActor(g);
    if (!actor) return end(410);
    if (g.reading || g.nextRead > Date.now()) return res.set('Retry-After', '5').sendStatus(429);
    const version = db.getRow('bulletins', g.bulletinId)?.v;
    if (!version) return end(404);
    g.reading = true;
    g.nextRead = Date.now() + 5000;
    try {
      const result = await verifiedRundown(db, actor, g.bulletinId, { version, includeDocuments: '1' });
      if (followers.get(key) !== g || !resolveActor(g)) return end(410);
      if ('error' in result) {
        if ([401, 403, 404].includes(result.status)) return end(result.status === 401 ? 410 : result.status);
        return res.status(409).json({ error: result.error });
      }
      if (!result.data.rundown.length) return res.sendStatus(409);
      if (parsed.data.snapshot === result.data.snapshot) return res.status(204).end();
      return res.json(result.data);
    } finally { g.reading = false; }
  });

  router.post('/graphics-control/disconnect', (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!allowed(req, false)) return res.sendStatus(403);
    const parsed = redeem.safeParse(req.body);
    if (!req.is('application/json') || Object.keys(req.query).length || !parsed.success) return res.sendStatus(400);
    followers.delete(digest(parsed.data.token));
    return res.status(204).end();
  });
  router.post('/bulletins/:id/ograf-disconnect', requireAuth, (req, res) => {
    res.set('Cache-Control', 'private, no-store');
    if (!allowed(req, true)) return res.sendStatus(403);
    return res.json({ revoked: revoke(req.auth!.sessionId, String(req.params.id)) });
  });
  return router;
}
