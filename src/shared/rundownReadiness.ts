import { plainText, storyTypeOf, validClipUrl, type BulletinStory } from './bulletins';
import type { ReadinessIssue } from './bulletinReadiness';
import { isVideoReady, type DeptRequest, type ReadinessItem } from './production';
import { requestMatchesEpisodeSegment } from './episodePlan';
import type { Guest, MediaFile, RundownSegment } from '../types';

export const readinessLabels = { text: 'النص', video: 'الفيديو', graphics: 'الجرافيك', guest: 'الضيف' };
export const readinessStates = { ready: 'جاهز', pending: 'قيد العمل', missing: 'ناقص', unused: 'غير مطلوب' };
export type ReadinessSignals = Record<keyof typeof readinessLabels, keyof typeof readinessStates>;
type Context = { requests: DeptRequest[]; media: MediaFile[]; guests: Guest[] };

/** Reflect only linked, visible records. A request is not proof that a video was delivered. */
function deliveries(signals: ReadinessSignals, requests: DeptRequest[]) {
  for (const request of requests) {
    if (request.deletedAt || request.status === 'CANCELLED') continue;
    const key = request.type === 'GRAPHICS' ? 'graphics'
      : request.type === 'MONTAGE' ? 'video' : request.type === 'GUEST' ? 'guest' : null;
    if (!key) continue;
    if (request.status === 'DONE') {
      if (key === 'graphics' && signals.graphics === 'unused') signals.graphics = 'ready';
      if (key === 'video' && signals.video === 'unused') signals.video = 'missing';
      if (key === 'guest' && signals.guest === 'unused') signals.guest = 'missing';
    } else if (signals[key] === 'unused' || signals[key] === 'ready') {
      signals[key] = request.status === 'REJECTED' ? 'missing' : 'pending';
    } else if (request.status === 'REJECTED') signals[key] = 'missing';
  }
  return signals;
}

export function storySignals(story: BulletinStory, issues: ReadinessIssue[], context: Context): ReadinessSignals {
  const type = storyTypeOf(story.type);
  const problems = new Set(issues.filter(issue => issue.storyId === story.id).map(issue => issue.code));
  const linked = context.requests.filter(request => requestMatchesEpisodeSegment(request.link, story.bulletinId, story.id)
    || (story.newsId && request.link?.kind === 'news' && request.link.newsId === story.newsId));
  const video = context.media.find(m => m.id === story.clipMediaId && m.mediaType === 'VIDEO' && !m.deletedAt);
  const guest = story.remoteGuest;
  const guestAvailable = guest && context.guests.some(g => g.id === guest.guestId && !g.deletedAt);
  const waitingForVideo = linked.some(r => !r.deletedAt && r.type === 'MONTAGE' && (r.status === 'OPEN' || r.status === 'ACCEPTED'));
  const hasVideo = story.clipMediaId ? !!video && !story.clipUrl : validClipUrl(story.clipUrl);
  const graphics = story.graphics ?? [];
  return deliveries({
    text: !type.read ? 'unused' : !plainText(story.script).trim() ? 'missing'
      : story.status !== 'APPROVED' || problems.has('APPROVAL') || problems.has('SOURCE_CHANGED') ? 'pending' : 'ready',
    video: !type.clip ? 'unused'
      : problems.has('MEDIA_RIGHTS') || story.mediaReview?.state === 'REJECTED' ? 'missing'
      : !hasVideo || !((story.clipSeconds ?? 0) > 0) || problems.has('VIDEO') ? (waitingForVideo ? 'pending' : 'missing')
      : problems.has('MEDIA_REVIEW') || (video?.videoStatus && !isVideoReady(video.videoStatus)) ? 'pending' : 'ready',
    graphics: graphics.some(g => !g.lines?.some(line => line.trim())) ? 'missing'
      : graphics.length || story.ografCue || story.approvedOgraf || story.approvedOgrafUsage || story.ografInstances?.some(i => !i.hidden) ? 'ready' : 'unused',
    guest: !guest ? 'unused'
      : !guestAvailable || guest.check?.status === 'FAILED' ? 'missing'
      : guest.confirmed ? 'ready' : 'pending',
  }, linked);
}

export function segmentSignals(segment: RundownSegment, items: ReadinessItem[], context: Context): ReadinessSignals {
  const item = (key: string) => items.find(i => i.key === key)?.state;
  const linked = context.requests.filter(r => requestMatchesEpisodeSegment(r.link, segment.episodeId, segment.id));
  const videoIds = new Set([...(segment.mediaIds ?? []), ...linked.filter(r => !r.deletedAt && r.type === 'MONTAGE' && r.status === 'DONE').map(r => r.resultMediaId)]);
  const videos = context.media.filter(m => videoIds.has(m.id) && m.mediaType === 'VIDEO');
  const videoState = item('video') ?? (segment.videoAssetUrl ? 'ready' : !videos.length ? 'unused'
    : videos.some(m => m.deletedAt) ? 'missing' : videos.every(m => isVideoReady(m.videoStatus)) ? 'ready' : 'pending');
  const hasPendingMontage = linked.some(r => !r.deletedAt && r.type === 'MONTAGE' && ['OPEN', 'ACCEPTED'].includes(r.status));
  return deliveries({
    text: item('text') ?? 'unused',
    video: item('media-rights') ? 'missing' : videoState === 'missing' && hasPendingMontage ? 'pending' : videoState,
    graphics: segment.approvedOgraf || segment.approvedOgrafUsage || segment.ografInstances?.some(i => !i.hidden) ? 'ready' : 'unused',
    guest: item('guest') ?? (segment.segmentType === 'LIVE_INTERVIEW' ? 'missing' : 'unused'),
  }, linked);
}

export function rundownWarning(signals?: ReadinessSignals): string | undefined {
  if (!signals) return;
  const needs = (['video', 'graphics'] as const)
    .filter(key => signals[key] === 'pending' || signals[key] === 'missing')
    .map(key => readinessLabels[key] + ' ' + readinessStates[signals[key]]);
  return needs.length ? needs.join(' · ') : undefined;
}
