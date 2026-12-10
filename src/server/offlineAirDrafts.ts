import { z } from 'zod';
import { OFFLINE_EPISODE_DRAFT_LIMIT, offlineEpisodeBriefSchema } from '../shared/offlineAir';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import type { SyncService } from './sync';
import { episodeBriefIsOnAir, OfflineAirError } from './offlineAir';
import { canRead } from './policy';
const id = z.string().min(1).max(200);
const segmentDraft = z.object({ segmentId: id, script: z.string().max(20000) });
const target = z.object({ id, baseV: z.number().int().positive(), userId: id, dbId: id });
const singleDraft = target.extend({ collection: z.enum(['episodes', 'bulletinStories']), ...segmentDraft.shape });
const episodeBriefDraft = target.extend({
  collection: z.literal('episodes'),
  lockV: z.number().int().positive(),
  brief: offlineEpisodeBriefSchema.strict().refine(brief => Object.keys(brief).length > 0),
}).strict();
const episodeBatch = target.extend({
  collection: z.literal('episodes'),
  lockV: z.number().int().positive(),
  segments: z.array(segmentDraft.strict()).min(1).max(OFFLINE_EPISODE_DRAFT_LIMIT),
}).strict().refine(batch => new Set(batch.segments.map(draft => draft.segmentId)).size === batch.segments.length);

function replaceEpisodeScripts(rundown: unknown, drafts: Array<z.infer<typeof segmentDraft>>) {
  const invalidSegment = () => new OfflineAirError(400, 'الفقرة غير موجودة أو معرّفها مكرر');
  if (!Array.isArray(rundown)) throw invalidSegment();
  const scripts = new Map(drafts.map(draft => [draft.segmentId, draft.script]));
  const seen = new Set<string>();
  const updated = rundown.map(segment => {
    if (!scripts.has(segment?.id)) return segment;
    if (seen.has(segment.id)) throw invalidSegment();
    seen.add(segment.id);
    return { ...segment, scriptText: scripts.get(segment.id) };
  });
  if (seen.size !== scripts.size) throw invalidSegment();
  return updated;
}

export function offlineDraftTarget(db: NewsroomDatabase, auth: AuthContext, collection: string, id: string) {
  if (collection !== 'episodes' && collection !== 'bulletinStories') throw new OfflineAirError(400, 'نوع المسودة غير صالح');
  const row = db.getRow(collection, id);
  if (!row || row.d.deletedAt) throw new OfflineAirError(404, 'المادة حذفت أو لم تعد متاحة');
  if (!canRead(auth, collection, row.d, (parent, parentId) => db.getRow(parent, parentId)?.d)) throw new OfflineAirError(403, 'لا تملك صلاحية قراءة المادة');
  return row;
}
export function applyOfflineDraft(db: NewsroomDatabase, sync: SyncService, auth: AuthContext, body: unknown, ip?: string) {
  const structured = body !== null && typeof body === 'object' ? body : {};
  const schema = 'brief' in structured ? episodeBriefDraft : 'segments' in structured ? episodeBatch : singleDraft;
  const parsed = schema.safeParse(body);
  if (!parsed.success) throw new OfflineAirError(400, 'المسودة غير صالحة');
  const value = parsed.data;
  if (value.userId !== auth.user.id || value.dbId !== db.dbId) throw new OfflineAirError(403, 'تغير المستخدم أو قاعدة البيانات؛ لم تطبق المسودة');
  if (db.getRow('settings', 'singleton')?.d.allowOfflineScriptEdits !== true) throw new OfflineAirError(403, 'عطلت المحطة تطبيق المسودات المحلية؛ تبقى المسودة محفوظة');
  const lockId = `${value.collection}:${value.id}`;
  // The surrounding business transaction holds the same lock as normal row and lease writes.
  if ('lockV' in value) db.serializeEditLock(lockId);
  const row = offlineDraftTarget(db, auth, value.collection, value.id);
  if (row.v !== value.baseV) throw new OfflineAirError(409, 'تغيرت المادة منذ تنزيل النسخة؛ قارن النسختين ولا تستبدل تعديل الزميل');
  const lease = db.getRow('editLocks', lockId);
  const lock = lease?.d;
  if (!lock || lock.userId !== auth.user.id || !(Date.parse(lock.expiresAt) > Date.now())) throw new OfflineAirError(409, 'يلزم قفل تحرير ساري تملكه');
  if ('lockV' in value && (lock.revokedAt || lease.v !== value.lockV)) {
    throw new OfflineAirError(409, 'تغيّر قفل التحرير؛ لم تُطبّق مسودات الحلقة');
  }
  const after = { ...row.d };
  if (value.collection === 'bulletinStories') {
    if (value.segmentId !== row.id) throw new OfflineAirError(400, 'القصة غير مطابقة');
    after.script = value.script;
  } else if ('brief' in value) {
    if (!auth.can('episodes.edit')) throw new OfflineAirError(403, 'لا تملك صلاحية تعديل موجز الحلقة');
    if (episodeBriefIsOnAir(db, after)) throw new OfflineAirError(409, 'الحلقة على الهواء. بقي الموجز محفوظًا على الجهاز');
    if (!offlineEpisodeBriefSchema.safeParse(after.brief ?? {}).success) throw new OfflineAirError(409, 'تعذّر التحقق من موجز الخادم. افتح الحلقة لمراجعته');
    after.brief = { ...after.brief, ...value.brief };
  } else {
    const drafts = 'segments' in value ? value.segments : [value];
    after.rundown = replaceEpisodeScripts(after.rundown, drafts);
  }
  const result = sync.apply(auth, [{ c: value.collection, id: value.id, op: 'upsert', baseV: value.baseV, d: after }], ip, false)[0];
  if (result.ok === false) throw new OfflineAirError(result.code === 'CONFLICT' ? 409 : 403, result.message || 'رفض الخادم تطبيق المسودة');
  return result;
}
