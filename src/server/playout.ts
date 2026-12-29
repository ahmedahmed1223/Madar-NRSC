import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { bulletinClipUploadId, bulletinMediaReviewIssue } from '../shared/bulletinMediaReview';
import { byRank, plainText, storyTiming, storyTypeOf, type BulletinStory } from '../shared/bulletins';
import { ENTITY_ID_PATTERN, type CollectionName, type EntityRow } from '../shared/collections';
import { mediaEditorialError, mediaRightsIssue, plannedMediaAirAt } from '../shared/mediaEditorial';
import { isVideoReady } from '../shared/production';
import { approvedEpisode, approvedStory, reviewed, visible } from '../shared/prompterCopy';
import { stationsOf } from '../shared/stations';
import { stationInAccountScope } from './accountStationScope';
import { requireAuth, type AuthContext } from './auth';
import type { NewsroomDatabase, UploadRecord } from './db';
import { studioMediaUpload } from './linkedMedia';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';

const day = z.strictObject({ kind: z.enum(['bulletin', 'episode']), date: z.iso.date() });
const selection = day.extend({ id: z.string().regex(ENTITY_ID_PATTERN), version: z.string().regex(/^[a-f0-9]{64}$/) });
const assetId = /^[a-zA-Z0-9_-][a-zA-Z0-9_.-]{0,127}$/;
const download = selection.extend({ itemId: z.string().regex(/^[a-zA-Z0-9_.:-]{1,257}$/), reference: z.string().regex(assetId) });
const unavailable = { error: 'لم تعد المادة متاحة لهذا الحساب.' };
const maxItems = 5000;
type Day = z.infer<typeof day>;
type Query = Day | z.infer<typeof selection> | z.infer<typeof download>;
type Item = { id: string; reference: string; title: string; mediaName: string; duration: number;
  kind: 'video' | 'audio' | 'image'; downloadable: boolean };
type SendFile = (req: Request, res: Response, record: UploadRecord) => Promise<void>;

function label(value: unknown, fallback: string) {
  const text = typeof value === 'string' ? plainText(value).replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069<>]/gu, ' ').trim() : '';
  return text && !/[\\/]|\b(?:data|file|javascript|https?):/i.test(text) ? text.slice(0, 240) : fallback;
}

function permitted(db: NewsroomDatabase, actor: AuthContext, kind: Day['kind']) {
  const station = actor.user.stationId;
  const module = kind === 'episode' ? 'programmes' : 'bulletins';
  return !!station && !!actor.user.departmentId && !assignedWorkOnly(actor.can) &&
    actor.can('rundown.view') && actor.can('media.view') && stationInAccountScope(actor.user, station, actor.accountScopeSettings) &&
    stationsOf(db.getRow('settings', 'singleton')?.d).some(s => s.id === station) &&
    ([module, 'media'] as const).every(key => moduleAllowed(actor, key, station) && actor.moduleScopeAllowed?.(key, station) !== false);
}

// Build the same projection for listing, selection and transfer. Do not reuse
// a previous request's permissions or let a caller choose an upload ID or URL.
function project(db: NewsroomDatabase, actor: AuthContext, show: EntityRow, query: Day, now: Date) {
  const station = actor.user.stationId!;
  const lookup = (c: CollectionName, id: string) => c === show.c && id === show.id ? show.d : db.getRow(c, id)?.d;
  const allowed = (row: EntityRow | null) => !!row?.d && !row.deleted && row.d.id === row.id &&
    !row.d.trashedAt && visible(row.d, station) && (!row.d.departmentId || row.d.departmentId === actor.user.departmentId) &&
    canRead(actor, row.c, row.d, lookup);
  const data = show.d;
  if (!allowed(show) || !ENTITY_ID_PATTERN.test(show.id) || !reviewed(data)) return;
  const bulletin = query.kind === 'bulletin';
  if (bulletin) {
    if (show.c !== 'bulletins' || data.date !== query.date || (data.stationId || data.ownerStationId) !== station) return;
  } else {
    if (show.c !== 'episodes' || typeof data.broadcastDate !== 'string' || data.broadcastDate.slice(0, 10) !== query.date ||
        !approvedEpisode(data) || typeof data.programId !== 'string' || !data.programId) return;
    const parent = db.getRow('programs', data.programId);
    if (!parent || !allowed(parent) || (parent.d.stationId || parent.d.ownerStationId) !== station) return;
  }
  const zone = lookup('settings', 'singleton')?.defaultTimezone;
  const live = db.getRow('onAir', show.id)?.d;
  const session = live?.status === 'LIVE' && live.startedAt ? { showId: show.id, startedAt: live.startedAt } : undefined;
  const items: Item[] = [];
  const files = new Map<string, { uploadId: string; airAt: Date | null }>();
  const pin = createHash('sha256').update(JSON.stringify([station, query.kind, query.date, show.id, show.v]));
  function add(id: string, title: unknown, reference: unknown, seconds: number, airAt: Date | null, story?: BulletinStory) {
    if (typeof reference !== 'string' || !assetId.test(reference) || items.length > maxItems) return;
    const row = db.getRow('media', reference);
    if (!row || !allowed(row)) return;
    const asset = row.d;
    const kind = asset.mediaType === 'VIDEO' ? 'video' : asset.mediaType === 'AUDIO' ? 'audio' : asset.mediaType === 'IMAGE' ? 'image' : null;
    if (!kind || asset.privateMessageMedia || (kind === 'video' && asset.videoStatus && !isVideoReady(asset.videoStatus)) ||
        mediaEditorialError(asset) || mediaRightsIssue(asset, now, airAt, session)) return;
    const owner = asset.ownerId || asset.uploadedById;
    if (!asset.stationId && !asset.ownerStationId && owner) {
      const home = typeof owner === 'string' && lookup('users', owner)?.stationId;
      if (home !== station) return;
    }
    if (asset.folderId && (typeof asset.folderId !== 'string' || !allowed(db.getRow('mediaFolders', asset.folderId)))) return;
    if (story && (kind !== 'video' || (story.mediaReview && story.mediaReview.state !== 'APPROVED') ||
        bulletinMediaReviewIssue(story.mediaReview, reference, asset))) return;
    const duration = !story && kind !== 'image' && asset.durationSeconds > 0 ? asset.durationSeconds : seconds;
    if (!Number.isFinite(duration) || duration <= 0 || duration > 86400) return;
    const uploadId = bulletinClipUploadId(asset);
    if (uploadId) {
      // The full cross-reference check scans library aliases. Run it once
      // for the requested bytes, not once per row of every catalog listing.
      const file = db.getUpload(uploadId);
      if (file?.scope === 'media' && file.sizeBytes > 0 && file.mimeType.startsWith(kind + '/') &&
          (asset.stationId || asset.ownerStationId || owner || lookup('users', file.uploadedBy)?.stationId === station)) {
        files.set(id, { uploadId, airAt });
      }
    }
    const mediaName = label(asset.originalName, label(asset.fileName, label(asset.title, reference)));
    const item = { id, title: label(title, mediaName), reference, mediaName, duration, kind, downloadable: files.has(id) } as const;
    items.push(item);
    pin.update(JSON.stringify([item, row.v, files.get(id)?.uploadId]));
  }
  if (bulletin) {
    const at = plannedMediaAirAt(query.date, data.startTime, zone);
    let elapsed = 0;
    for (const row of db.listBulletinStories(show.id).sort((a, b) => byRank(a.d, b.d))) {
      const story = row.d as BulletinStory;
      if (!allowed(row) || story.bulletinId !== show.id || !ENTITY_ID_PATTERN.test(row.id)) continue;
      const timing = storyTiming(story, data.readingWpm);
      const airAt = at ? new Date(at.getTime() + (elapsed + timing.clipOffset) * 1000) : null;
      elapsed += timing.total;
      if (!approvedStory(data, story) || !storyTypeOf(story.type).clip || !story.clipMediaId || story.clipUrl) continue;
      if (story.newsId && Date.parse(lookup('news', story.newsId)?.embargoUntil) > now.getTime()) continue;
      pin.update(JSON.stringify([row.id, row.v]));
      add(row.id, story.slug, story.clipMediaId, story.clipSeconds, airAt, story);
    }
  } else {
    const segments = data.rundown ?? data.rundownSegments;
    if (!Array.isArray(segments)) return;
    const ids = new Set<string>();
    for (const segment of segments) {
      if (!segment || typeof segment.id !== 'string' || !ENTITY_ID_PATTERN.test(segment.id) ||
          ids.has(segment.id) || (segment.episodeId && segment.episodeId !== show.id)) return;
      ids.add(segment.id);
      if (!visible(segment, station) || !reviewed(segment) || segment.segmentType === 'GROUP' || !Array.isArray(segment.mediaIds)) continue;
      if (segment.newsId && Date.parse(lookup('news', segment.newsId)?.embargoUntil) > now.getTime()) continue;
      const airAt = plannedMediaAirAt(query.date, data.startTime, zone, segment.startTimeOffset);
      for (const ref of new Set(segment.mediaIds)) {
        if (typeof ref === 'string') add(segment.id + ':' + ref, segment.title, ref, segment.durationSeconds, airAt);
      }
    }
  }
  if (!items.length || items.length > maxItems) return;
  const time = typeof data.startTime === 'string' && /^(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d)?$/.test(data.startTime)
    ? data.startTime.slice(0, 5) : '';
  const meta = { id: show.id, title: label(data.title, bulletin ? 'نشرة' : 'حلقة'), time, version: pin.digest('hex') };
  return { meta, items, files, session };
}

export function playoutRouter(db: NewsroomDatabase, sendFile: SendFile) {
  const router = Router();
  router.get(['/catalog', '/rundown', '/download'], requireAuth, async (req, res) => {
    res.setHeader('X-Madar-Playout', '1');
    const route = req.path.toLowerCase().replace(/\/$/, '');
    const parsed = route === '/catalog' ? day.safeParse(req.query) :
      route === '/download' ? download.safeParse(req.query) : selection.safeParse(req.query);
    if (!parsed.success || req.method !== 'GET' || req.headers.range || Object.keys(req.body ?? {}).length) {
      return res.status(400).json({ error: 'تحقّق من نوع القائمة والتاريخ والاختيار.' });
    }
    const actor = req.auth!;
    const query = parsed.data as Query;
    if (!permitted(db, actor, query.kind)) return res.status(403).json({ error: 'لا يتيح حسابك قراءة قائمة التشغيل.' });
    const collection = query.kind === 'bulletin' ? 'bulletins' : 'episodes';
    const now = new Date();
    if (!('id' in query)) {
      const items = db.listBroadcastDates(collection, query.date, query.date).flatMap(row => {
        const source = project(db, actor, row, query, now);
        return source ? [source.meta] : [];
      });
      if (items.length > maxItems) return res.status(413).json({ error: 'تجاوز عدد القوائم الحد المسموح.' });
      items.sort((a, b) => (a.time || '99:99').localeCompare(b.time || '99:99') || a.id.localeCompare(b.id));
      return res.json({ ...query, items });
    }
    const show = db.getRow(collection, query.id);
    const source = show && project(db, actor, show, query, now);
    if (!source) return res.status(404).json(unavailable);
    if (query.version !== source.meta.version) return res.status(409).json({ error: 'تغيّرت القائمة. أعد اختيارها.' });
    if (!('itemId' in query)) return res.json({ ...query, title: source.meta.title, items: source.items });
    const selected = source.files.get(query.itemId);
    if (!selected || !source.items.some(item => item.id === query.itemId && item.reference === query.reference)) {
      return res.status(404).json(unavailable);
    }
    const asset = db.getRow('media', query.reference)?.d;
    const checked = asset && studioMediaUpload(db, actor, selected.uploadId, asset);
    if (!checked || checked.active.some(other => mediaRightsIssue(other, now, selected.airAt, source.session))) {
      return res.status(404).json(unavailable);
    }
    const file = checked.upload;
    res.setHeader('X-Madar-Media-Size', String(file.sizeBytes));
    await sendFile(req, res, file);
  });
  return router;
}
