import { z } from 'zod';
import { ENTITY_ID_PATTERN, isLockActive, lockIdFor, type CollectionName } from '../shared/collections';
import type { EpisodeTimingMediaProposal, EpisodeTimingReview } from '../shared/episodeTimingReview';
import { mediaRightsIssue, plannedMediaAirAt } from '../shared/mediaEditorial';
import { countWords, readingSeconds } from '../shared/readTime';
import { formatSecondsToTime, plannedRundownTiming, recalculateRundown } from '../shared/rundown';
import type { Episode, MediaAsset, RundownSegment } from '../types';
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
  reviewedMedia: z.array(z.object({ segmentId: id, assetId: id, assetV: version }).strict()).max(500).default([]),
}).strict().refine(({ selectedIds, reviewedMedia }) =>
  new Set(reviewedMedia.map(asset => asset.segmentId)).size === reviewedMedia.length &&
  reviewedMedia.every(asset => selectedIds.includes(asset.segmentId)));

type Lookup = NonNullable<Parameters<typeof canRead>[3]>;

function reportMediaProposal(segment: RundownSegment, db: NewsroomDatabase, auth: AuthContext,
  lookup: Lookup, now: Date, useAt: Date | null,
): EpisodeTimingMediaProposal | undefined {
  const ids = new Set(Array.isArray(segment.mediaIds) ? segment.mediaIds : []);
  let candidate: EpisodeTimingMediaProposal | undefined;
  for (const id of ids) {
    if (typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) continue;
    const row = db.getRow('media', id);
    const asset = row?.d as MediaAsset | undefined;
    if (!row || !asset || asset.id !== id || asset.deletedAt || !canRead(auth, 'media', asset, lookup)) continue;
    if (asset.mediaType !== 'VIDEO' && asset.mediaType !== 'AUDIO') continue;
    if (asset.rights?.status !== 'CLEARED') continue;

    // A linked report may contain source clips. Only one eligible timed asset can represent its full runtime.
    const duration = asset.durationSeconds ?? NaN;
    const seconds = typeof duration === 'number' ? Math.round(duration) : NaN;
    const knownDuration = Number.isSafeInteger(seconds) && seconds > 0;
    const useThrough = useAt && knownDuration ? new Date(useAt.getTime() + Math.max(duration, seconds) * 1000) : useAt;
    if (asset.rights.expiresAt && (!useThrough || !Number.isFinite(useThrough.getTime()))) continue;
    if (mediaRightsIssue(asset, now, useThrough)) continue;
    if (candidate || !knownDuration) return undefined;
    candidate = {
      source: 'MEDIA_DURATION', seconds, assetId: row.id, assetV: row.v,
      assetTitle: asset.title || asset.fileName || 'مادة مرتبطة',
    };
  }
  return candidate;
}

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
  const now = new Date();
  const timeZone = lookup('settings', 'singleton')?.defaultTimezone;
  const review: EpisodeTimingReview = {
    episodeId: id, scope: { dbId: db.dbId, userId: auth.user.id }, baseV: row.v, lockV: lease.v, slotMinutes: episode.durationMinutes,
    rows: rundown.map((segment, index) => {
      const { durationSeconds, startSeconds } = timing.rows[index];
      if (durationSeconds !== null) return { segmentId: segment.id, title: segment.title, durationSeconds };
      const useAt = startSeconds === null ? null
        : plannedMediaAirAt(episode.broadcastDate, episode.startTime, timeZone, formatSecondsToTime(startSeconds));
      const media = segment.segmentType === 'REPORT' ? reportMediaProposal(segment, db, auth, lookup, now, useAt) : undefined;
      return { segmentId: segment.id, title: segment.title, durationSeconds, proposal: media ?? suggestion(segment) };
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
  const { baseV, lockV, dbId, userId, selectedIds, reviewedMedia } = parsed.data;
  if (userId !== auth.user.id || dbId !== db.dbId) throw new BusinessWriteError(403, 'تغيّر الحساب أو قاعدة البيانات.');
  db.serializeEditLock(lockIdFor('episodes', id));
  const { row, review, rundown } = buildReview(db, auth, id);
  if (review.baseV !== baseV || review.lockV !== lockV) {
    throw new BusinessWriteError(409, 'تغيّرت نسخة الحلقة أو قفل التحرير. أعد فتح معاينة التوقيت.');
  }
  const selected = new Set(selectedIds);
  const mediaBySegment = new Map(reviewedMedia.map(asset => [asset.segmentId, asset]));
  const proposals = new Map<string, number>();
  for (const entry of review.rows) {
    if (!selected.has(entry.segmentId)) continue;
    const binding = mediaBySegment.get(entry.segmentId);
    const proposal = entry.proposal;
    if (proposal?.source === 'MEDIA_DURATION'
      ? binding?.assetId !== proposal.assetId || binding.assetV !== proposal.assetV
      : !!binding) {
      throw new BusinessWriteError(409, 'تغيّرت مدة المادة أو حقوقها أو صلاحية الوصول إليها. أعد فتح معاينة التوقيت.');
    }
    if (proposal) proposals.set(entry.segmentId, proposal.seconds);
  }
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
