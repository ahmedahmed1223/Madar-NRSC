import { z } from 'zod';
import { ENTITY_ID_PATTERN, isLockActive, lockIdFor, type CollectionName } from '../shared/collections';
import type { EpisodeTimingReview } from '../shared/episodeTimingReview';
import { countWords, readingSeconds } from '../shared/readTime';
import { plannedRundownTiming, recalculateRundown } from '../shared/rundown';
import type { Episode, RundownSegment } from '../types';
import type { AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const id = z.string().regex(ENTITY_ID_PATTERN);
const version = z.number().int().positive();
const selection = z.object({
  userId: id, dbId: z.string().min(1).max(200), baseV: version, lockV: version,
  selectedIds: z.array(id).min(1).max(500).refine(ids => new Set(ids).size === ids.length),
}).strict();

function suggestion(segment: RundownSegment): EpisodeTimingReview['rows'][number]['proposal'] {
  if (segment.segmentType === 'REPORT') {
    const target = segment.report?.targetSeconds;
    return typeof target === 'number' && Number.isSafeInteger(target) && target > 0
      ? { seconds: target, source: 'REPORT_TARGET' } : undefined;
  }
  if (segment.segmentType === 'INTRO' || segment.segmentType === 'OUTRO' || segment.segmentType === 'NEWS_ITEM') {
    const seconds = readingSeconds(countWords(segment.scriptText));
    if (seconds > 0) return { seconds: Math.max(5, seconds), source: 'SCRIPT_READING' };
  }
}

function buildReview(db: NewsroomDatabase, auth: AuthContext, id: string) {
  const lookup = (collection: CollectionName, rowId: string) => db.getRow(collection, rowId)?.d;
  const row = db.getRow('episodes', id);
  const episode = row?.d as Episode | undefined;
  if (!row || !episode || episode.deletedAt || !canRead(auth, 'episodes', episode, lookup)) {
    throw new BusinessWriteError(404, 'الحلقة غير متاحة.');
  }
  if (!auth.can('episodes.edit') && !auth.can('rundown.edit')) {
    throw new BusinessWriteError(403, 'صلاحية تعديل الرانداون مطلوبة لمراجعة المقترحات وتطبيقها.');
  }
  if (db.getRow('onAir', id)?.d.status === 'LIVE' ||
      ['ON_AIR', 'READY_FOR_BROADCAST', 'BROADCASTED', 'ARCHIVED', 'CANCELLED'].includes(episode.status)) {
    throw new BusinessWriteError(409, 'يمكن تعديل مقترحات التوقيت في رانداون قيد الإعداد فقط.');
  }
  const lease = db.getRow('editLocks', lockIdFor('episodes', id));
  if (!lease || !isLockActive(lease.d) || lease.d.userId !== auth.user.id) {
    throw new BusinessWriteError(409, 'يلزم قفل تحرير ساري للحلقة. أعد فتح المراجعة بعد الحصول عليه.');
  }
  const rundown = Array.isArray(episode.rundown) ? episode.rundown : [];
  if (rundown.some(segment => typeof segment?.id !== 'string' || !ENTITY_ID_PATTERN.test(segment.id)) ||
      new Set(rundown.map(segment => segment.id)).size !== rundown.length) {
    throw new BusinessWriteError(409, 'تعذّر مطابقة الفقرات المحفوظة. راجع الرانداون أولًا.');
  }
  const timing = plannedRundownTiming(rundown, episode.durationMinutes);
  const review: EpisodeTimingReview = {
    episodeId: id, scope: { dbId: db.dbId, userId: auth.user.id }, baseV: row.v, lockV: lease.v, slotMinutes: episode.durationMinutes,
    rows: rundown.map((segment, index) => {
      const { durationSeconds } = timing.rows[index];
      return {
        segmentId: segment.id, title: segment.title, durationSeconds,
        proposal: durationSeconds === null ? suggestion(segment) : undefined,
      };
    }),
  };
  return { row, review, rundown };
}

export function readEpisodeTimingReview(db: NewsroomDatabase, auth: AuthContext, id: string): EpisodeTimingReview {
  return buildReview(db, auth, id).review;
}

export function applyEpisodeTimingReview(db: NewsroomDatabase, sync: SyncService, auth: AuthContext, id: string, body: unknown, ip?: string) {
  const parsed = selection.safeParse(body);
  if (!parsed.success) throw new BusinessWriteError(400, 'اختيار مدد الفقرات غير صالح.');
  const { baseV, lockV, dbId, userId, selectedIds } = parsed.data;
  if (userId !== auth.user.id || dbId !== db.dbId) throw new BusinessWriteError(403, 'تغيّر الحساب أو قاعدة البيانات.');
  db.serializeEditLock(lockIdFor('episodes', id));
  const { row, review, rundown } = buildReview(db, auth, id);
  if (review.baseV !== baseV || review.lockV !== lockV) {
    throw new BusinessWriteError(409, 'تغيّرت نسخة الحلقة أو قفل التحرير. أعد فتح معاينة التوقيت.');
  }
  const selected = new Set(selectedIds);
  const proposals = new Map(review.rows.flatMap(entry =>
    selected.has(entry.segmentId) && entry.proposal ? [[entry.segmentId, entry.proposal.seconds] as const] : []));
  if (proposals.size !== selected.size) throw new BusinessWriteError(409, 'بعض المدد المحددة غير متاحة. أعد فتح معاينة التوقيت.');
  const patched = rundown.map(segment => proposals.has(segment.id)
    ? { ...segment, durationSeconds: proposals.get(segment.id)! } : segment);
  const calculated = recalculateRundown(patched);
  const updated = patched.map((segment, index) => ({
    ...segment, startTimeOffset: calculated[index].startTimeOffset, endTimeOffset: calculated[index].endTimeOffset,
  }));
  const result = sync.apply(auth, [{ c: 'episodes', id, op: 'upsert', baseV, d: { ...row.d, rundown: updated } }], ip, false)[0];
  if (result.ok === false) throw new BusinessWriteError(result.code === 'CONFLICT' ? 409 : 403, result.message || 'تعذّر حفظ المدد المحددة.');
  return { episodeId: id, version: result.row.v };
}
