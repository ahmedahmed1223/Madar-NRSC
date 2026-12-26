import { apiService } from './api';
import { RbacService } from './rbacService';
import { dataStore } from './dataStore';
import { routeToPath } from './router';
import { isApprover, plainText, readSeconds, validClipUrl } from '../shared/bulletins';
import { totalVideoSeconds, videoLines, videosOf } from '../shared/newsVideos';
import type { NewsItem, User } from '../types';
import { chooseNewsGraphics, hasNewsGraphics } from './newsRundownGraphics';

import { PULLABLE_NEWS } from '../shared/newsRundown';
export { PULLABLE_NEWS };

/** Newsroom text for the anchor: the lead (summary) or the first paragraph of the story. */
export const anchorCopyFromNews = (n: { summary?: string; content?: string }) => {
  const lead = (n.summary || '').trim();
  if (lead) return lead;
  return plainText(n.content || '').split('\n').find((l) => l.trim()) || '';
};

export async function pullNewsIntoBulletin(n: NewsItem, bulletinId: string, active: () => boolean) {
  const media = apiService.getMedia();
  const clips = videosOf(n);
  // The story's own clips (in order) come first; otherwise a video attached to it.
  const firstLibrary = clips.find((v) => v.kind === 'library' && v.mediaId);
  const attached = (n.mediaIds || []).map((id) => media.find((m) => m.id === id)).find((m) => m?.mediaType === 'VIDEO');
  const video = firstLibrary ? media.find((m) => m.id === firstLibrary.mediaId) : attached;
  const clipTotal = totalVideoSeconds(clips);
  const clipSeconds = clipTotal || (video?.durationSeconds ? Math.round(video.durationSeconds) : undefined);
  const graphics = hasNewsGraphics(n) ? await chooseNewsGraphics(n, 'bulletins', bulletinId, clipSeconds, () =>
    active() && rundownTargets(apiService.getCurrentUser(), 'bulletins').some(t => t.id === bulletinId) &&
    !apiService.getBulletinStories(bulletinId).some(s => s.newsId === n.id && !s.killed)) : {};
  const notes = clips.length
    ? `مقاطع الفيديو بالترتيب:\n${videoLines(clips, (id) => {
        const m: any = media.find((x) => x.id === id);
        return m ? m.title || m.fileName : undefined;
      }).join('\n')}`.slice(0, 1900)
    : undefined;
  return apiService.saveBulletinStory({
    bulletinId,
    slug: n.shortTitle || n.title,
    type: video || clips.length ? 'VO' : 'READER',
    script: anchorCopyFromNews(n),
    newsId: n.id,
    ...(n.aiAssisted && { aiAssisted: true }),
    newsUpdatedAt: n.updatedAt,
    newsSourceSnapshot: anchorCopyFromNews(n),
    clipMediaId: video?.id,
    clipUrl: !video && clips.length === 1 && clips[0].kind === 'link' && validClipUrl(clips[0].url) ? clips[0].url : undefined,
    clipSeconds,
    ...(graphics.approvedOgrafUsage && { approvedOgraf: graphics.approvedOgraf,
      approvedOgrafUsage: { mode: 'static' as const, values: graphics.approvedOgrafUsage.values } }),
    ...(graphics.ografInstances && { ografInstances: graphics.ografInstances }),
    directorNotes: notes,
    status: 'DRAFT',
  });
}

export type RundownTarget = 'bulletins' | 'episodes';
const openEpisodes = new Set(['PLANNING', 'IN_PREPARATION', 'PREPARING', 'READY', 'RECORDING', 'RECORDED', 'EDITING']);

export function canTargetRundown(user: User, target: RundownTarget) {
  const can = (key: string) => RbacService.hasPermission(user, key);
  return RbacService.canOpenScreen(user, target) && (target === 'episodes'
    ? can('episodes.edit') || can('rundown.edit')
    : can('bulletins.edit') || can('bulletins.approve') || apiService.getBulletins().some(b => b.editorId === user.id));
}

export function rundownTargets(user: User, target: RundownTarget) {
  if (!canTargetRundown(user, target)) return [];
  if (target === 'episodes') {
    const programs = new Map(apiService.getPrograms().map(p => [p.id, p]));
    return apiService.getEpisodes().filter(e => openEpisodes.has(e.status) && apiService.getOnAir(e.id)?.status !== 'LIVE')
      .map(e => ({ id: e.id, label: [e.broadcastDate, e.startTime, e.programName || programs.get(e.programId)?.name, e.title].filter(Boolean).join(' · ') }));
  }
  const actor = { id: user.id, role: user.role, canEdit: RbacService.hasPermission(user, 'bulletins.edit'),
    canApprove: RbacService.hasPermission(user, 'bulletins.approve') };
  return apiService.getBulletins().filter(b => b.status === 'PLANNING' && (actor.canEdit || isApprover(b, actor))
    && apiService.getOnAir(b.id)?.status !== 'LIVE')
    .map(b => ({ id: b.id, label: [b.date, b.startTime, b.title].join(' · ') }));
}

/** Re-read the target immediately before appending. Lost receipts reopen the existing item. */
export async function addNewsToRundown(news: NewsItem, target: RundownTarget, id: string, user: User, active: () => boolean) {
  const scope = dataStore.workspaceEntryScope(user.id);
  const current = () => !!scope && scope === dataStore.workspaceEntryScope(user.id) && active();
  if (!current() || !id) throw new Error('أعد فتح الخبر وحدد الوجهة.');
  const rows = await dataStore.loadCollectionContext(target, id);
  if (!current() || !rows.length || !dataStore.collectionContextComplete(target, id)) throw new Error('تعذّر التحقق من الوجهة.');
  const source = apiService.getNews().find(n => n.id === news.id);
  if (!source || source.updatedAt !== news.updatedAt || !PULLABLE_NEWS.includes(source.status) ||
    dataStore.hasPendingWrite('news', news.id) || !anchorCopyFromNews(source).trim()) {
    throw new Error('راجع نص الخبر وحالته وتأكد من حفظ آخر تعديل قبل الإضافة.');
  }
  if (!rundownTargets(apiService.getCurrentUser(), target).some(t => t.id === id)) throw new Error('لم تعد الوجهة متاحة للإعداد.');
  const confirm = async (collection: 'episodes' | 'bulletinStories', recordId: string) => {
    const result = await dataStore.awaitWrite(collection, recordId);
    if (!result.ok) throw new Error(result.message || 'لم يؤكّد الخادم الحفظ. أعد التحقق من الوجهة.');
    if (!current()) throw new Error('تغيّر سياق العمل.');
    const row = dataStore.confirmedRow(collection, recordId);
    if (!row?.d || row.d.deletedAt) throw new Error('تعذّر التحقق من النسخة المحفوظة.');
    return row.d;
  };
  if (target === 'bulletins') {
    const prior = apiService.getBulletinStories(id).find(s => s.newsId === source.id && !s.killed);
    const story = prior ?? await pullNewsIntoBulletin(source, id, current);
    const saved = await confirm('bulletinStories', story.id);
    if (saved.newsId !== source.id || saved.bulletinId !== id || saved.killed) throw new Error('تغيّر ارتباط القصة. راجع النشرة.');
    return { existing: !!prior, path: routeToPath({ nav: 'bulletins', bulletinId: id, bulletinStoryId: story.id }) };
  }
  const episode = apiService.getEpisodeById(id);
  if (!episode || dataStore.hasPendingWrite('episodes', id)) throw new Error('انتظر تأكيد حفظ الحلقة ثم أعد المحاولة.');
  const prior = episode.rundown?.find(s => s.newsId === source.id);
  const scriptText = anchorCopyFromNews(source);
  const durationSeconds = Math.max(1, readSeconds(scriptText));
  const graphics = !prior && hasNewsGraphics(source) ? await chooseNewsGraphics(source, target, id, durationSeconds, () =>
    current() && !dataStore.hasPendingWrite('episodes', id) &&
    rundownTargets(apiService.getCurrentUser(), target).some(t => t.id === id) &&
    !apiService.getEpisodeById(id)?.rundown?.some(segment => segment.newsId === source.id)) : {};
  const segment = prior ?? apiService.addRundownSegment(id, {
    segmentType: 'NEWS_ITEM', newsId: source.id, newsTitle: source.title, title: source.shortTitle || source.title,
    scriptText, durationSeconds, ...graphics,
  }).rundown?.find(s => s.newsId === source.id);
  const saved = await confirm('episodes', id);
  if (!segment || !saved.rundown?.some((s: { id: string; newsId?: string }) => s.id === segment.id && s.newsId === source.id)) {
    throw new Error('تعذّر التحقق من حفظ الفقرة.');
  }
  return { existing: !!prior, path: routeToPath({ nav: 'episode-workspace', episodeId: id, episodeSegmentId: segment.id }) };
}
