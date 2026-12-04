import { createPrivateKey, randomUUID, sign } from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { Router, type Request, type Response } from 'express';
import type { NewsroomDatabase } from './db';
import { requireAuth } from './auth';
import { canRead, POLICIES } from './policy';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';

type Target = 'news' | 'tasks' | 'episodes';
interface Attachment { id: string; materialId: string; startMs: number | null; endMs: number | null }
const idLike = (value: unknown): value is string => typeof value === 'string' && /^[\w:.-]{1,200}$/.test(value);
const targetLike = (type: unknown): type is Target => type === 'news' || type === 'tasks' || type === 'episodes';
const error = (res: Response, status: number, code: string) => res.status(status).json({ code });
const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
const ms = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= 604_800_000;
export function clipRange(start: unknown, end: unknown) {
  if (start != null && !ms(start)) return null;
  if (end != null && (!ms(end) || end <= (start as number | null ?? 0))) return null;
  return { startMs: start ?? null, endMs: end ?? null } as Pick<Attachment, 'startMs' | 'endMs'>;
}

type Audit = (actor: NonNullable<Request['auth']>['user'], action: string, type: string, id: string, severity: string, details: string, ip?: string) => void;

export function mediaArchiveRouter(db: NewsroomDatabase, audit: Audit) {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  const baseUrl = process.env.MEDIADB_INTERNAL_BASE_URL;
  const pem = process.env.MEDIADB_ARCHIVE_PRIVATE_KEY?.replace(/\\n/g, '\n');
  if (!baseUrl || !pem) {
    router.get('/capabilities', (_req, res) => res.json({ enabled: false }));
    return router;
  }
  const base = new URL(baseUrl);
  if (!['https:', 'http:'].includes(base.protocol) || base.username || base.password || base.pathname !== '/' || base.search || base.hash)
    throw new Error('Invalid MEDIADB_INTERNAL_BASE_URL');
  const key = createPrivateKey(pem);
  if (key.asymmetricKeyType !== 'rsa' || (key.asymmetricKeyDetails?.modulusLength ?? 0) < 2048) throw new Error('Invalid archive RSA key');

  async function call(req: Request, path: string, signal?: AbortSignal) {
    const now = Math.floor(Date.now() / 1000);
    const unsigned = encode({ alg: 'RS256', typ: 'JWT' }) + '.' + encode({
      sub: req.auth!.user.id, aud: 'mediadb-archive-v1', iss: 'madar', iat: now, exp: now + 45,
    });
    const headers = { Authorization: 'Bearer ' + unsigned + '.' + sign('RSA-SHA256', Buffer.from(unsigned), key).toString('base64url') };
    const range = req.get('Range');
    return fetch(new URL('/internal/v1/archive' + path, base), {
      redirect: 'error', signal: signal || AbortSignal.timeout(20_000),
      headers: range ? { ...headers, Range: range } : headers,
    });
  }

  function proxy(pathFor: (req: Request) => string | null, media = false) {
    return async (req: Request, res: Response) => {
      const path = pathFor(req);
      if (!path) return error(res, 400, 'INVALID_ARCHIVE_REQUEST');
      const abort = new AbortController();
      const timer = setTimeout(() => abort.abort(), 20_000);
      res.once('close', () => abort.abort());
      try {
        const result = await call(req, path, abort.signal);
        if (result.headers.has('X-Request-Id')) res.set('X-Request-Id', result.headers.get('X-Request-Id')!);
        if (!media || ![200, 206, 416].includes(result.status) || !result.body)
          return res.status(result.status).json(await result.json());
        clearTimeout(timer);
        for (const name of ['Content-Type', 'Content-Length', 'Content-Range', 'Accept-Ranges', 'Content-Disposition']) {
          const value = result.headers.get(name);
          if (value) res.set(name, value);
        }
        res.status(result.status);
        await pipeline(Readable.fromWeb(result.body as never), res);
      } catch {
        if (!res.headersSent) return error(res, 503, 'ARCHIVE_UNAVAILABLE');
        if (!res.writableEnded) res.destroy();
      } finally { clearTimeout(timer); }
    };
  }
  function query(req: Request, names: string[]) {
    const values = new URLSearchParams();
    for (const name of names) {
      const value = req.query[name];
      if (typeof value === 'string' && value.length <= 1000) values.set(name, value);
    }
    return '?' + values;
  }
  const filters = ['q', 'state', 'category', 'tag', 'type', 'from', 'to', 'cursor', 'limit'];
  router.get('/capabilities', async (req, res) => {
    try {
      const result = await call(req, '/capabilities');
      if (result.ok) return res.json({ ...(await result.json()), enabled: true });
      await result.body?.cancel();
      return result.status < 500 ? res.json({ enabled: false }) : error(res, 503, 'ARCHIVE_UNAVAILABLE');
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
  });
  router.get('/materials', proxy(req => '/materials' + query(req, filters)));
  router.get('/facets', proxy(req => '/facets' + query(req, filters)));
  router.get('/transcripts', proxy(req => '/transcripts' + query(req, ['q', 'state'])));
  router.get('/storage/sources', proxy(() => '/storage/sources'));
  router.get('/storage/:source/entries', proxy(req => idLike(req.params.source)
    ? '/storage/' + encodeURIComponent(req.params.source) + '/entries' + query(req, ['q', 'folder', 'cursor', 'deep']) : null));
  router.get('/materials/:id', proxy(req => idLike(req.params.id) ? '/materials/' + encodeURIComponent(req.params.id) : null));
  for (const kind of ['materials', 'storage/files']) {
    for (const action of ['thumbnail', 'stream']) {
      router.get('/' + kind + '/:id/' + action, proxy(req => idLike(req.params.id) ? '/' + kind + '/' + encodeURIComponent(req.params.id) + '/' + action : null, true));
    }
  }

  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  function target(req: Request) {
    const { type, id } = req.params;
    if (!targetLike(type) || typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) return null;
    const record = lookup(type, id);
    if (!record || record.deletedAt || !canRead(req.auth!, type, record, lookup)) return null;
    const denial = POLICIES[type]({ auth: req.auth!, collection: type, kind: 'update', before: record,
      after: { ...record, archiveAttachments: true }, list: collection => db.listCollection(collection).map(row => row.d) });
    return { type, id, key: 'media_archive:v1:' + type + ':' + id, editable: !denial };
  }
  function attachments(value: string | null): Attachment[] { return value ? JSON.parse(value) as Attachment[] : []; }
  const reference = ({ id, startMs, endMs }: Attachment) => ({ id, startMs, endMs });
  router.get('/attachments/:type/:id/:attachmentId', proxy(req => {
    const dest = target(req);
    const item = dest && attachments(db.getMeta(dest.key)).find(value => value.id === req.params.attachmentId);
    return item ? '/materials/' + encodeURIComponent(item.materialId) : null;
  }));
  router.get('/attachments/:type/:id', (req, res) => {
    const dest = target(req);
    if (!dest) return error(res, 404, 'TARGET_NOT_FOUND');
    return res.json({ items: attachments(db.getMeta(dest.key)).map(reference), editable: dest.editable });
  });
  router.post('/attachments/:type/:id', async (req, res) => {
    const dest = target(req);
    if (!dest) return error(res, 404, 'TARGET_NOT_FOUND');
    if (!dest.editable) return error(res, 403, 'ATTACHMENT_FORBIDDEN');
    const materialId: unknown = req.body?.materialId;
    const range = clipRange(req.body?.startMs, req.body?.endMs);
    if (!idLike(materialId) || !range) return error(res, 400, 'INVALID_ATTACHMENT');
    try {
      const material = await call(req, '/materials/' + encodeURIComponent(materialId));
      if (!material.ok) {
        await material.body?.cancel();
        return error(res, material.status, 'MATERIAL_UNAVAILABLE');
      }
      if (!(await material.json()).canPlay) return error(res, 403, 'ATTACHMENT_FORBIDDEN');
    } catch { return error(res, 503, 'ARCHIVE_UNAVAILABLE'); }
    return db.transaction(() => {
      const current = target(req);
      if (!current?.editable) return error(res, 403, 'ATTACHMENT_FORBIDDEN');
      const items = attachments(db.lockMeta(current.key, '[]'));
      const existing = items.find(item => item.materialId === materialId && item.startMs === range.startMs && item.endMs === range.endMs);
      if (existing) return res.json(reference(existing));
      if (items.length >= 50) return error(res, 409, 'ATTACHMENT_LIMIT');
      const item = { id: randomUUID(), materialId, ...range };
      db.setMeta(current.key, JSON.stringify([...items, item]));
      audit(req.auth!.user, 'ARCHIVE_ATTACHMENT_ADDED', current.type, current.id, 'INFO', item.id, req.ip);
      return res.status(201).json(reference(item));
    });
  });
  router.delete('/attachments/:type/:id/:attachmentId', (req, res) => db.transaction(() => {
    const dest = target(req);
    if (!dest) return error(res, 404, 'TARGET_NOT_FOUND');
    if (!dest.editable) return error(res, 403, 'ATTACHMENT_FORBIDDEN');
    const items = attachments(db.lockMeta(dest.key, '[]'));
    const next = items.filter(item => item.id !== req.params.attachmentId);
    if (next.length !== items.length) {
      db.setMeta(dest.key, JSON.stringify(next));
      audit(req.auth!.user, 'ARCHIVE_ATTACHMENT_REMOVED', dest.type, dest.id, 'INFO', String(req.params.attachmentId), req.ip);
    }
    return res.sendStatus(204);
  }));
  return router;
}
