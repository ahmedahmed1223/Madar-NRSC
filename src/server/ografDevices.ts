import { createHash, randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { type AuthContext, buildAuthContext, currentBusinessActor, requireAuth } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { controlSelection } from './ografControlSource';
import { controlCatalog, hasGraphicsRundownScope, ografStudioControl, verifiedRundown } from './ografRundown';
import { prompterCatalog } from './prompterCatalog';
import { canRead } from './policy';
import { createRateLimiter } from './rateLimit';

// Only fingerprints are stored. No web credentials or operator bearer keys are persisted.
const registry = 'ograf.control.devices.v1';
const hex = z.string().regex(/^[0-9a-f]{64}$/);
const registration = z.strictObject({
  name: z.string().trim().min(1).max(80).regex(/^[^<>\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+$/u),
  fingerprint: hex, mode: z.enum(['lan', 'internet']),
});
const revision = z.strictObject({ revision: z.int().positive() });
const catalogAccess = revision.extend({ allowCatalog: z.boolean() });
const studioAccess = revision.extend({ allowOgraf: z.boolean(), allowPrompter: z.boolean() });
const assignment = z.union([revision.extend({ bulletinId: z.null() }),
  revision.extend({ bulletinId: z.string().min(1).max(200), version: z.int().positive(), snapshot: hex })]);
const report = z.strictObject({ bulletinId: z.string().min(1).max(512), snapshot: hex,
  mode: z.enum(['preview', 'output']), layers: z.array(z.int().min(0).max(99)).max(100) });
const machineRequest = z.discriminatedUnion('action', [
  z.object({ action: z.literal('/sync'), body: z.strictObject({ token: hex, snapshot: hex.optional(),
    state: report.optional(), selector: controlSelection.optional() }) }),
  z.object({ action: z.literal('/catalog'), body: z.strictObject({ token: hex, date: z.iso.date() }) }),
  z.object({ action: z.literal('/select'), body: controlSelection.extend({ token: hex, version: z.int().positive() }) }),
]);
const devices = z.array(registration.extend({
  id: z.uuid(), createdAt: z.iso.datetime(), owner: z.string(), station: z.string(), department: z.string(),
  revision: z.int().positive(), bulletinId: z.string().optional(), allowCatalog: z.boolean().optional(),
  allowOgraf: z.boolean().optional(), allowPrompter: z.boolean().optional(),
})).max(256);
type Device = z.infer<typeof devices>[number];
const permitted = (actor: AuthContext | null): actor is AuthContext =>
  !!actor && (actor.can('system.settings') || actor.can('media.graphics_approve')) && hasGraphicsRundownScope(actor);
const owned = (actor: AuthContext, d: Device) => actor.user.id === d.owner &&
  actor.user.stationId === d.station && actor.user.departmentId === d.department;
const denied = { error: 'لا يملك حسابك إدارة أجهزة هذا القسم والمحطة.' };
const changed = { error: 'تغيّر ربط الجهاز. حدّث القائمة وراجع النشرة قبل المحاولة.' };
const bad = { error: 'راجع بيانات جهاز الكنترول وإصدار الربط.' };
const local = (ip?: string) => /^(127\.|::1$)/.test((ip ?? '').replace(/^::ffff:/i, ''));
function lan(req: Request) {
  // Do not accept the address of a reverse proxy as evidence of a private client.
  if (req.get('X-Forwarded-For') && !req.ips.length) return false;
  const ip = (req.ip ?? '').replace(/^::ffff:/i, '');
  return !!isIP(ip) && (local(ip) || /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|f[cd][\da-f]{2}:)/i.test(ip));
}
function loopback(req: Request) {
  return local(req.socket.remoteAddress) && !req.get('X-Forwarded-For') && !req.get('X-Forwarded-Proto') &&
    /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(req.get('host') ?? '');
}

export function ografDevices(db: NewsroomDatabase) {
  const router = Router();
  const active = new Set<string>();
  const seen = new Map<string, number>();
  const lastSync = new Map<string, number>();
  const reported = new Map<string, { mode: 'output' | 'preview'; layers: number[]; current: boolean;
    revision: number; at: number; fromCatalog: boolean }>();
  const read = (lock = false) => devices.parse(JSON.parse((lock ? db.lockMeta(registry, '[]') : db.getMeta(registry)) ?? '[]'));
  function present(actor: AuthContext, d: Device) {
    const last = seen.get(d.id);
    const live = reported.get(d.id);
    const connected = !!last && Date.now() - last < 35000;
    const b = d.bulletinId && db.getRow('bulletins', d.bulletinId)?.d;
    const accessible = b && !b.deletedAt && (b.stationId ?? b.ownerStationId) === d.station &&
      (!b.ownerStationId || b.ownerStationId === d.station) && canRead(actor, 'bulletins', b);
    return { id: d.id, name: d.name, mode: d.mode, fingerprint: d.fingerprint, revision: d.revision,
      createdAt: d.createdAt, lastSeenAt: last ? new Date(last).toISOString() : undefined, connected,
      allowCatalog: d.allowCatalog === true,
      allowOgraf: d.allowOgraf === true, allowPrompter: d.allowPrompter === true,
      ...(connected && live?.revision === d.revision && Date.now() - live.at < 35000 &&
        (live.fromCatalog ? d.allowCatalog : accessible) && {
        state: { mode: live.mode, layers: live.layers, current: live.current, fromCatalog: live.fromCatalog },
      }),
      ...(accessible && b ? { bulletinId: d.bulletinId, bulletinTitle: b.title } : {}) };
  }
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  function resolve(d: Device) {
    const user = db.getRow('users', d.owner)?.d;
    const credentials = db.getCredentials(d.owner);
    if (!user || user.deletedAt || user.isActive === false || !credentials || credentials.mustChangePassword ||
        (credentials.lockedUntil && Date.parse(credentials.lockedUntil) > Date.now())) return null;
    const actor = buildAuthContext(db, user, 'graphics-device:' + d.id);
    return permitted(actor) && owned(actor, d) ? actor : null;
  }
  // Bind a device to four read routes only. Neither a browser session nor a
  // device allowed to browse the legacy graphics catalog grants these rights.
  const recheck = new WeakMap<Request, () => AuthContext | null>();
  const studio = (grant: 'allowOgraf' | 'allowPrompter'): RequestHandler => (req, res, next) => {
    const token = /^MadarDevice ([a-f0-9]{64})$/.exec(req.get('Authorization') ?? '')?.[1];
    const paths = grant === 'allowPrompter' ? ['/catalog', '/script'] : ['/catalog', '/playlist'];
    if (req.method !== 'GET' || !paths.includes(req.path) || !token || req.auth || req.get('Cookie') ||
        req.get('Origin') || (!req.secure && !loopback(req))) return res.sendStatus(403);
    const fingerprint = createHash('sha256').update(token, 'utf8').digest('hex');
    const device = read().find(d => d.fingerprint === fingerprint);
    if (!device?.[grant] || (device.mode === 'lan' ? !lan(req) : !req.secure)) return res.sendStatus(403);
    const actor = resolve(device);
    if (!actor) return res.sendStatus(403);
    const generation = db.generation;
    recheck.set(req, () => generation === db.generation && read().some(d => d.id === device.id &&
      d.revision === device.revision && d.fingerprint === fingerprint && d[grant]) ? resolve(device) : null);
    seen.set(device.id, Date.now());
    req.auth = actor;
    next();
  };
  const limiter = createRateLimiter({ windowMs: 60_000, max: 120, key: req => req.ip ?? 'unknown',
    message: 'انتظر قبل تحديث مواد الاستوديو.' });
  router.use('/studio/prompter', limiter, studio('allowPrompter'), prompterCatalog(db), (_req, res) => res.sendStatus(404));
  router.use('/studio/ograf', limiter, studio('allowOgraf'), ografStudioControl(db, req => recheck.get(req)?.() ?? null),
    (_req, res) => res.sendStatus(404));
  router.post(['/sync', '/catalog', '/select'], createRateLimiter({ windowMs: 60_000, max: 300, key: req => req.ip ?? 'unknown',
    message: 'انتظر قبل تحديث قائمة التشغيل.' }), async (req, res) => {
    if (req.get('Origin') || req.get('Cookie') || (!req.secure && !loopback(req))) return res.sendStatus(403);
    const input = machineRequest.safeParse({ action: req.path.replace(/\/$/, ''), body: req.body });
    if (!input.success || !req.is('application/json') || Object.keys(req.query).length) return res.sendStatus(400);
    const command = input.data;
    const fingerprint = createHash('sha256').update(command.body.token, 'utf8').digest('hex');
    const device = read().find(d => d.fingerprint === fingerprint);
    if (!device || (device.mode === 'lan' ? !lan(req) : !req.secure)) return res.sendStatus(403);
    const generation = db.generation;
    const actor = resolve(device);
    const sync = command.action === '/sync' ? command.body : null;
    if (!actor || ((!sync || sync.selector) && device.allowCatalog !== true)) return res.sendStatus(403);
    if (active.has(device.id)) return res.set('Retry-After', '5').sendStatus(429);
    const now = Date.now();
    if (sync && now - (lastSync.get(device.id) ?? 0) < 1500) return res.set('Retry-After', '2').sendStatus(429);
    if (sync) lastSync.set(device.id, now);
    seen.set(device.id, now);
    if (command.action === '/catalog') return res.json(controlCatalog(db, actor, command.body.date));
    reported.delete(device.id);
    const selector = command.action === '/select' ? { date: command.body.date, kind: command.body.kind, id: command.body.id }
      : command.body.selector;
    const id = selector?.id ?? device.bulletinId;
    const version = id && db.getRow(selector?.kind === 'episode' ? 'episodes' : 'bulletins', id)?.v;
    if (!id || !version) return res.sendStatus(409);
    if (command.action === '/select' && version !== command.body.version) return res.sendStatus(409);
    const fresh = () => generation === db.generation &&
      read().some(d => d.id === device.id && d.revision === device.revision && d.fingerprint === fingerprint &&
        (selector ? d.allowCatalog === true : d.bulletinId === id))
      ? resolve(device) : null;
    active.add(device.id);
    try {
      const result = await verifiedRundown(db, actor, id, { version, includeDocuments: '1' }, fresh, selector);
      const current = fresh();
      if (!current) return res.sendStatus(403);
      if ('error' in result || !result.data.rundown.length) return res.sendStatus(409);
      // Share just a pointer into this approved list, never a playback command or a script.
      const air = db.getRow('onAir', id)?.d;
      const story = air?.currentSegmentId;
      if (air?.episodeId === id && air.status === 'LIVE' && !air.deletedAt &&
          typeof story === 'string' && story.length <= 512 && !/[\uD800-\uDFFF]/u.test(story) &&
          result.data.rundown.some(entry => entry.storyId === story) &&
          canRead(current, 'onAir', air, (kind, key) => db.getRow(kind, key)?.d)) {
        res.set('X-Madar-Live-Story', encodeURIComponent(story));
      }
      const state = sync?.state;
      if (state?.bulletinId === result.data.bulletinId) {
        reported.set(device.id, { mode: state.mode, layers: [...new Set(state.layers)],
          current: state.snapshot === result.data.snapshot, revision: device.revision,
          fromCatalog: !!selector, at: now });
      }
      if (sync?.snapshot === result.data.snapshot) return res.status(204).end();
      return res.json(result.data);
    } finally { active.delete(device.id); }
  });

  router.use(requireAuth, (req, res, next) => {
    if (!req.secure && !loopback(req)) return res.status(403).json({ error: 'يلزم اتصال آمن لإدارة أجهزة الكنترول.' });
    if (!permitted(req.auth ?? null)) return res.status(403).json(denied);
    if (req.method !== 'GET' && (!req.is('application/json') || Object.keys(req.query).length)) return res.status(400).json(bad);
    next();
  });
  router.get('/', (req, res) => {
    const actor = req.auth!;
    return res.json({ items: read().filter(d => owned(actor, d)).map(d => present(actor, d)) });
  });
  router.post('/', (req, res) => {
    const input = registration.safeParse(req.body);
    if (!input.success) return res.status(400).json(bad);
    const saved = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
      if (!permitted(actor)) return null;
      const records = read(true);
      if (records.length >= 256 || records.filter(d => owned(actor, d)).length >= 32 ||
          records.some(d => d.fingerprint === input.data.fingerprint || (owned(actor, d) && d.name === input.data.name))) return false;
      const device: Device = { ...input.data, owner: actor.user.id, station: actor.user.stationId!,
        department: actor.user.departmentId!, id: randomUUID(), createdAt: new Date().toISOString(), revision: 1 };
      db.setMeta(registry, JSON.stringify([...records, device]));
      recordAuditEntry(db, actor.user, 'GRAPHICS_DEVICE_ADDED', 'settings', device.id, 'INFO', 'ربط جهاز جرافيك بالقراءة فقط', req.ip);
      return present(actor, device);
    });
    if (saved === null) return res.status(403).json(denied);
    if (!saved) return res.status(409).json({ error: 'الجهاز أو الاسم مستخدم، أو بلغت حد الأجهزة. راجع القائمة.' });
    return res.status(201).json({ device: saved });
  });
  router.post(['/:id/assign', '/:id/revoke', '/:id/catalog-access', '/:id/studio-access'], async (req, res) => {
    const path = req.path.replace(/\/$/, '').toLowerCase();
    const remove = path.endsWith('/revoke');
    const parsed = remove ? revision.safeParse(req.body) : path.endsWith('/studio-access') ?
      studioAccess.safeParse(req.body) : path.endsWith('/catalog-access') ?
      catalogAccess.safeParse(req.body) : assignment.safeParse(req.body);
    if (!parsed.success) return res.status(400).json(bad);
    const input = parsed.data;
    const initial = req.auth!;
    const id = String(req.params.id);
    const before = read().find(d => d.id === id && owned(initial, d));
    if (!before) return res.status(404).json(denied);
    if (before.revision !== input.revision) return res.status(409).json(changed);
    const generation = db.generation;
    const access = 'allowCatalog' in input ? input as z.infer<typeof catalogAccess> : null;
    const grant = 'allowPrompter' in input ? input as z.infer<typeof studioAccess> : null;
    const link = 'bulletinId' in input ? input as z.infer<typeof assignment> : null;
    if (link && 'version' in link) {
      const result = await verifiedRundown(db, initial, link.bulletinId,
        { version: link.version, snapshot: link.snapshot, includeDocuments: '1' });
      if ('error' in result) return res.status(result.status).json({ error: result.error });
      if (!result.data.rundown.length) return res.status(409).json({ error: 'لا توجد رسومات معتمدة ظاهرة في النشرة.' });
    }
    const updated = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: initial.user.id, sessionId: initial.sessionId }, true);
      if (!permitted(actor) || !owned(actor, before) || db.generation !== generation) return null;
      const records = read(true);
      const device = records.find(d => d.id === id && owned(actor, d));
      if (!device || device.revision !== input.revision) return false;
      if (remove) records.splice(records.indexOf(device), 1);
      else {
        if (grant) { device.allowPrompter = grant.allowPrompter; device.allowOgraf = grant.allowOgraf; }
        else if (access) device.allowCatalog = access.allowCatalog;
        else device.bulletinId = link?.bulletinId ?? undefined;
        device.revision++;
      }
      db.setMeta(registry, JSON.stringify(records));
      if (grant) recordAuditEntry(db, actor.user, 'GRAPHICS_DEVICE_STUDIO_ACCESS', 'settings', id, 'INFO',
        'قراءة جهاز الاستوديو، الملقّن ' + (grant.allowPrompter ? 'مفعّل' : 'متوقف') +
          '، كنترول OGraf ' + (grant.allowOgraf ? 'مفعّل' : 'متوقف'), req.ip);
      else if (access) recordAuditEntry(db, actor.user, 'GRAPHICS_DEVICE_CATALOG', 'settings', id, 'INFO',
        access.allowCatalog ? 'السماح للجهاز بتصفح قوائم الجرافيك' : 'إيقاف تصفح قوائم الجرافيك للجهاز', req.ip);
      else recordAuditEntry(db, actor.user, remove ? 'GRAPHICS_DEVICE_REVOKED' : 'GRAPHICS_DEVICE_ASSIGNED',
        'settings', id, 'INFO', remove ? 'إلغاء ربط جهاز الجرافيك' : link?.bulletinId ? 'تعيين نشرة لجهاز الجرافيك' : 'فك تعيين النشرة', req.ip);
      return remove ? { ok: true } : { device: present(actor, device) };
    });
    if (updated === null) return res.status(403).json(denied);
    if (!updated) return res.status(409).json(changed);
    if (remove) seen.delete(id);
    lastSync.delete(id);
    reported.delete(id);
    return res.json(updated);
  });
  return router;
}
