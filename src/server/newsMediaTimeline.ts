import { isDeepStrictEqual } from 'node:util';
import { ENTITY_ID_PATTERN, SINGLETON_ID } from '../shared/collections';
import { mediaRightsIssue, plannedMediaAirAt } from '../shared/mediaEditorial';
import { cueDurationError, newsTimelineError, sameMediaTimeline, storyTimelineError, type NewsMediaCue } from '../shared/newsMediaTimeline';
import { videosOf } from '../shared/newsVideos';
import type { MediaAsset, NewsItem } from '../types';
import type { BulletinStory } from '../shared/bulletins';
import type { AuthContext } from './auth';
import { stationBindingVisible } from './policy';
import type { SyncMutationContext } from './syncMutation';
import { SyncReject } from './syncStampers';

type EditorialRecord = Partial<Pick<NewsItem, 'mediaTimeline' | 'mediaIds' | 'videos' | 'videoUrl' | 'mainImageUrl' |
  'stationId' | 'deletedAt'> & Pick<BulletinStory, 'bulletinId' | 'clipMediaId' | 'clipSeconds' | 'clipUrl' | 'killed'>> &
  { ownerStationId?: string; status?: string };

/** Called inside the ordinary sync transaction; no asset URLs or copies are persisted in the cut. */
export function checkMediaTimeline(context: SyncMutationContext, auth: AuthContext, collection: 'news' | 'bulletinStories',
  before: EditorialRecord | null | undefined, after: EditorialRecord) {
  // Clients predating the editor omit the field. Only an explicit [] clears it.
  const omitted = !Object.hasOwn(after, 'mediaTimeline');
  if (omitted || after.deletedAt) {
    if (before?.mediaTimeline) after.mediaTimeline = before.mediaTimeline;
    else delete after.mediaTimeline;
  }
  if (after.mediaTimeline === undefined || after.deletedAt) return;
  const story = collection === 'bulletinStories';
  const issue = story ? storyTimelineError(after.mediaTimeline, after) : newsTimelineError(after.mediaTimeline, after);
  if (issue) throw new SyncReject('INVALID', issue);
  if (!after.mediaTimeline.length) {
    delete after.mediaTimeline;
    return;
  }
  const bindings = (item: EditorialRecord) => story
    ? [item.bulletinId, item.clipMediaId, item.clipUrl, item.clipSeconds]
    : [item.stationId, item.ownerStationId, item.mediaIds, item.videos, item.videoUrl, item.mainImageUrl];
  const sameBindings = before && isDeepStrictEqual(bindings(before), bindings(after));
  if (omitted && !sameBindings) throw new SyncReject('INVALID', 'تغيّرت مصادر المونتاج. افتح الشريط الزمني وراجع المقاطع قبل الحفظ.');
  const advancing = before?.status !== after.status && ['READY', 'UNDER_REVIEW', 'APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(after.status ?? '');
  if (before && !before.deletedAt && !before.killed && sameMediaTimeline(before.mediaTimeline, after.mediaTimeline)
      && sameBindings && !advancing) return;

  const videos = videosOf(after);
  const settings = context.lookup('settings', SINGLETON_ID);
  const show = story && after.bulletinId ? context.lookup('bulletins', after.bulletinId) : undefined;
  const airAt = show ? plannedMediaAirAt(show.date, show.startTime, settings?.defaultTimezone) : undefined;
  const resolve = (cue: NewsMediaCue) => {
    if (story) return cue.sourceId === 'story-clip' ? after.clipMediaId : cue.sourceId;
    if (cue.kind === 'cover') return undefined;
    if (cue.kind !== 'video') return cue.sourceId;
    const video = videos.find(item => item?.id === cue.sourceId);
    return video?.kind === 'library' ? video.mediaId : undefined;
  };
  // A split clip can be referenced many times. Resolve access once per file per transaction.
  const checked = new Map<string, MediaAsset>();
  const resolveAsset = (id: string): MediaAsset => {
    if (typeof id !== 'string' || !ENTITY_ID_PATTERN.test(id)) throw new SyncReject('INVALID', 'مرجع مادة المونتاج غير صالح.');
    const previous = checked.get(id);
    if (previous) return previous;
    const row = context.db.getRow('media', id);
    const asset = row?.d;
    const owner = asset?.ownerId || asset?.uploadedById;
    const station = asset?.stationId ?? asset?.ownerStationId ?? (owner ? context.lookup('users', owner)?.stationId : undefined);
    if (!auth.can('media.view') || !row || row.deleted || !asset || asset.deletedAt || asset.privateMessageMedia ||
        !stationBindingVisible(auth, station, settings) || !stationBindingVisible(auth, asset.ownerStationId, settings) ||
        auth.moduleScopeAllowed?.('media', station) === false || !context.visible(auth, row)) {
      throw new SyncReject('FORBIDDEN', 'إحدى مواد الشريط الزمني غير متاحة لك. راجع المرفقات والصلاحيات.');
    }
    if (story) {
      const rights = mediaRightsIssue(asset, new Date(), airAt);
      if (rights) throw new SyncReject('INVALID', 'لا يمكن إرفاق المادة بالرانداون: ' + rights);
    }
    checked.set(id, asset);
    return asset;
  };
  for (const cue of after.mediaTimeline) {
    const id = resolve(cue);
    if (!id) continue;
    const asset = resolveAsset(id);
    if (asset.mediaType !== cue.kind.toUpperCase()) throw new SyncReject('INVALID', 'نوع الملف لا يطابق نوع المقطع.');
    const error = cueDurationError(cue, asset.durationSeconds);
    if (error) throw new SyncReject('INVALID', error);
  }
}
