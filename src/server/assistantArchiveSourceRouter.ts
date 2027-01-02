import { createHash, createPublicKey } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { type AuthContext, currentBusinessActor, requireAuth } from './auth';
import type { NewsroomDatabase } from './db';
import { archiveRequest, legacyArchiveOrigin, readArchiveConnection } from './mediaArchiveConnection';
import { moduleAllowed } from './moduleAccess';
import { canRead, stationBindingVisible } from './policy';
import { createRateLimiter } from './rateLimit';
import { assistantDisabled, assistantRuntimeRevision } from './aiWorkspace/assistantSettings';

const id = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const selection = z.strictObject({
  target: z.enum(['news', 'episodes']),
  targetId: id,
  attachmentId: id,
});
type Selection = z.infer<typeof selection>;
const point = z.number().int().min(0).max(604_800_000).nullable();
const attachment = z.object({
  id,
  materialId: z.string().regex(/^[\w:.-]{1,200}$/).refine(value => value !== '.' && value !== '..'),
  startMs: point,
  endMs: point,
  origin: z.string().optional(),
}).refine(value => value.endMs === null || value.endMs > (value.startMs ?? 0));
const recordedAttachments = z.array(attachment).max(50);
const material = z.object({ materialId: z.string(), durationMs: z.number().int().nonnegative().optional().nullable() });
const maxBytes = 64 * 1024;

function unavailable(res: Response, status = 404) {
  return res.status(status).json({
    success: false, code: 'ASSISTANT_SOURCE_UNAVAILABLE',
    error: 'لم يعد المصدر المحدّد متاحًا للاقتراح. حدّث قائمة المرفقات.',
  });
}

function explicitId(...bindings: unknown[]) {
  const declared = bindings.filter(value => value !== undefined && value !== null && value !== '');
  if (!declared.length || !declared.every(value => value === declared[0])) return;
  const parsed = id.safeParse(declared[0]);
  return parsed.success ? parsed.data : undefined;
}

/** Pin only a persisted attachment, its canonical record and a fresh operator. */
function readPin(db: NewsroomDatabase, auth: AuthContext, input: Selection, actorId: string | undefined, expectedDb: string | undefined) {
  return db.transaction(() => {
    const databaseId = db.getMeta('db_id');
    if (db.maintenance.paused || !databaseId || databaseId !== expectedDb || actorId !== auth.user.id) return;
    const session = db.getSession(auth.sessionId, true);
    if (session?.userId !== actorId || !(Date.parse(session.expiresAt) > Date.now())) return;
    const actor = currentBusinessActor(db, { userId: actorId, sessionId: auth.sessionId });
    if (!actor || actor.user.isActive !== true || !actor.can('media.view') ||
        actor.user.stationId !== auth.user.stationId || actor.user.departmentId !== auth.user.departmentId) return;

    const lookup = (collection: CollectionName, id: string) => {
      const row = db.getRow(collection, id);
      return row && !row.deleted && !row.d?.deletedAt ? row.d : undefined;
    };
    const row = db.getRow(input.target, input.targetId);
    const record = row?.d;
    if (!row || row.deleted || record?.deletedAt || record?.id !== input.targetId || !Number.isSafeInteger(row.v) ||
        !canRead(actor, input.target, record, lookup)) return;

    let programme;
    if (input.target === 'episodes') {
      const programId = id.safeParse(record.programId);
      if (!programId.success) return;
      programme = db.getRow('programs', programId.data);
      if (!programme || programme.deleted || programme.d?.deletedAt || programme.d?.id !== programId.data ||
          !Number.isSafeInteger(programme.v) || !canRead(actor, 'programs', programme.d, lookup)) return;
    }
    // Production records without an explicit station do not inherit one from the producer's account.
    const station = explicitId(record.stationId, record.ownerStationId, programme?.d.stationId, programme?.d.ownerStationId);
    const settings = lookup('settings', 'singleton');
    const department = explicitId(record.departmentId, programme?.d.departmentId);
    if ((record.departmentId || programme?.d.departmentId) && (!department || department !== actor.user.departmentId)) return;
    if (!station || station !== actor.user.stationId || !Array.isArray(settings?.stations) ||
        settings.stations.filter((item: {id?: unknown}) => item?.id === station).length !== 1 ||
        !stationBindingVisible(actor, station, settings) ||
        !moduleAllowed(actor, 'media', station) || !moduleAllowed(actor, input.target === 'episodes' ? 'programmeAi' : 'editorialAi', station)) return;

    const raw = db.getMeta('media_archive:v1:' + input.target + ':' + input.targetId);
    const items = raw && recordedAttachments.safeParse(JSON.parse(raw));
    if (!items || !items.success) return;
    const selected = items.data.filter(item => item.id === input.attachmentId);
    if (selected.length !== 1) return;
    const source = selected[0];
    const connection = readArchiveConnection(db);
    if (connection.state !== 'configured' || (source.origin ?? legacyArchiveOrigin(db)) !== connection.base.origin) return;

    const publicKey = createPublicKey(connection.key).export({ type: 'spki', format: 'der' });
    const signature = createHash('sha256').update(JSON.stringify([
      databaseId, db.tombstoneFloor(), actorId, actor.user.role, station, actor.user.departmentId ?? null,
      input.target, input.targetId, row.v, programme?.id ?? null, programme?.v ?? null,
      source.id, source.materialId, source.startMs, source.endMs, connection.base.origin,
    ])).update(publicKey).digest('hex');
    return { source, revision: row.v, connection, databaseId, signature };
  });
}

async function boundedMaterial(response: globalThis.Response) {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json') || !response.body) {
    await response.body?.cancel();
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let json = '', bytes = 0;
  let ended = false;
  try {
    for (;;) {
      const item = await reader.read();
      if (item.done) { ended = true; break; }
      bytes += item.value.byteLength;
      if (bytes > maxBytes) return;
      json += decoder.decode(item.value, { stream: true });
    }
    const parsed = material.safeParse(JSON.parse(json + decoder.decode()));
    return parsed.success ? parsed.data : undefined;
  } finally {
    if (!ended) void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Mounted under the workspace assistant's normal authentication and CSRF guards. */
export function assistantArchiveSourceRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); }, requireAuth);
  router.get('/', (_req, res) => assistantRuntimeRevision(db) ? res.json({ available: true }) : assistantDisabled(res));
  const limit = createRateLimiter({
    windowMs: 60_000, max: 15, key: req => req.auth!.user.id,
    message: 'تم تجاوز حد فحص مصادر المساعد. حاول بعد دقيقة.',
  });

  router.post('/', limit, async (req: Request, res: Response) => {
    const revision = assistantRuntimeRevision(db);
    if (!revision) return assistantDisabled(res);
    const input = selection.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length > 0) {
      return res.status(400).json({ success: false, code: 'INVALID_ASSISTANT_REQUEST', error: 'اختر مرفقًا محفوظًا.' });
    }
    const target = input.data;
    const auth = req.auth!;
    const actorId = req.get('X-NRCS-Assistant-Actor');
    const databaseId = req.get('X-NRCS-Assistant-Database');
    try {
      const pin = readPin(db, auth, target, actorId, databaseId);
      if (!pin) return unavailable(res);
      const reply = await archiveRequest(pin.connection, auth.user.id,
        '/materials/' + encodeURIComponent(pin.source.materialId), { signal: AbortSignal.timeout(4500) });
      if (!reply.ok) {
        await reply.body?.cancel();
        return unavailable(res, [401, 403, 404].includes(reply.status) ? 404 : 503);
      }
      const metadata = await boundedMaterial(reply);
      const { startMs, endMs } = pin.source;
      if (!metadata || metadata.materialId !== pin.source.materialId ||
          (metadata.durationMs != null && ((startMs !== null && startMs >= metadata.durationMs) ||
            (endMs !== null && endMs > metadata.durationMs)))) return unavailable(res);
      const current = readPin(db, auth, target, actorId, databaseId);
      if (current?.signature !== pin.signature) return unavailable(res);
      if (assistantRuntimeRevision(db) !== revision) return assistantDisabled(res);

      return res.json({
        success: true,
        scope: { userId: auth.user.id, dbId: pin.databaseId },
        data: {
          kind: 'protected-archive-source', classification: 'local-only',
          source: {
            ...target, revision: pin.revision, startMs, endMs,
            path: '/' + target.target + '/' + encodeURIComponent(target.targetId),
            checkedAt: new Date().toISOString(),
          },
          suggestions: [startMs !== null && endMs !== null
            ? 'راجع المقطع المحدّد في مَشهد وثبّت سياق الاقتباس قبل الاستشهاد به.'
            : 'افتح المرفق في مَشهد. إذا كان الاقتباس من مقطع زمني، حدّد بدايته ونهايته.'],
        },
      });
    } catch {
      return unavailable(res, 503);
    }
  });
  return router;
}
