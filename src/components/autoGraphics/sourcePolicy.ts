import type { MediaFile, NewsItem } from '../../types';
import { nextApprovalStep, type Bulletin, type BulletinStory } from '../../shared/bulletins';
import { isApprovedMaterial } from '../../shared/dailyDashboardSummaries';
import { mediaEditorialError, mediaRightsIssue } from '../../shared/mediaEditorial';
import { plainText } from '../../shared/newsWorkflow';

export function eligibleArticle(item: NewsItem, station: string, now = Date.now()) {
  return !!station && item.stationId === station && isApprovedMaterial(item, now) &&
    (!item.embargoUntil || Number.isFinite(Date.parse(item.embargoUntil))) && !item.messageOrigin &&
    !!item.title?.trim() && !!(item.summary?.trim() || item.content?.trim());
}

export function eligibleStory(story: BulletinStory, bulletin: Bulletin, station: string, article?: NewsItem) {
  return !!station && (bulletin.stationId ?? bulletin.ownerStationId) === station &&
    (!bulletin.ownerStationId || bulletin.ownerStationId === station) && !bulletin.deletedAt &&
    !story.deletedAt && !story.killed && !story.floated && story.bulletinId === bulletin.id &&
    story.status === 'APPROVED' && !!story.approvedAt && !!story.approvedById &&
    !nextApprovalStep(bulletin,story) && !!story.script?.trim() &&
    (!story.newsId || (!!article && article.id === story.newsId && eligibleArticle(article,station) &&
      (!story.newsUpdatedAt || story.newsUpdatedAt === article.updatedAt)));
}

// Local editorial text is copied as plain copy, never interpreted as plan commands.
export function sourceCopy(html: string) {
  const cleaned = plainText(html).replace(/\|/g,'،');
  if (!cleaned || cleaned.length > 6000) throw Error('اختر مادة نصية حتى ٦٠٠٠ حرف أو الصق مقتطفًا أقصر.');
  const lines: string[] = [];
  for (const sentence of cleaned.split(/(?<=[؟!。.]|[؛])\s+/u)) {
    let line = '';
    for (const word of sentence.split(' ')) {
      if (word.length > 300) throw Error('اختصر السطر الطويل قبل استخدامه.');
      if (line && line.length + word.length > 299) { lines.push(line); line = ''; }
      line = line ? line + ' ' + word : word;
    }
    if (line) lines.push(line);
  }
  return lines.join('\n');
}

export const MAX_AUDIO_BYTES = 16_000_000;
export function audioPath(row: MediaFile, now = new Date(), through?: Date) {
  const path = row.fileUrl || row.url;
  if (row.mediaType !== 'AUDIO' || row.deletedAt || row.privateMessageMedia || !path ||
      !/^\/api\/v1\/media\/files\/[a-zA-Z0-9_-]+$/.test(path) ||
      row.rights?.status !== 'CLEARED' || row.rights.origin === 'ONE_TIME' ||
      mediaEditorialError(row) || mediaRightsIssue(row,now,through) ||
      (row.fileSizeBytes ?? row.fileSize ?? 0) > MAX_AUDIO_BYTES || (row.durationSeconds ?? 0) > 300) return;
  return path;
}
