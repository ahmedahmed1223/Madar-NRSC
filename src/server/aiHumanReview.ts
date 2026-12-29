import { AI_REVIEW_REQUIRED, episodeAiText, type AiReviewFields, type AiReviewReceipt } from '../shared/aiHumanReview';
import { storyContentChanged, type BulletinStory } from '../shared/bulletins';
import { reviewedContentChanged } from '../shared/newsApproval';
import type { Episode, NewsItem, User } from '../types';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { SyncReject } from './syncStampers';
import { policyMatches } from '../shared/aiEditorialPolicy';
import { activeStationPolicy } from './aiStudioGovernanceRouter';
import type { AuthContext } from './auth';

/** Called for a new server-issued receipt only. Never trust the proposal or a client-supplied policy flag. */
export function requirePolicySupervisor(db: NewsroomDatabase, actor: AuthContext,
  collection: 'news' | 'bulletinStories' | 'episodes', row: NewsItem | BulletinStory | Episode) {
  const news = collection === 'news' ? row as NewsItem : undefined;
  const story = collection === 'bulletinStories' ? row as BulletinStory : undefined;
  const episode = collection === 'episodes' ? row as Episode : undefined;
  const parent = story ? db.getRow('bulletins', story.bulletinId)?.d :
    episode ? db.getRow('programs', episode.programId)?.d : undefined;
  const author = news?.authorId || story?.writerId || episode?.producerId;
  const station = news?.stationId || episode?.stationId || parent?.stationId || parent?.ownerStationId ||
    (author && db.getRow('users', author)?.d.stationId) || actor.user.stationId;
  const { rules } = activeStationPolicy(db, station, episode ? 'programmes' : 'news', true);
  const restricted = rules.filter(item => item.action === 'supervisor');
  if (!restricted.length) return;
  const text = news ? [news.title, news.shortTitle, news.content, news.summary, news.keywords, news.sourceName,
    news.sourceId && db.getRow('sources', news.sourceId)?.d.name] :
    story ? [story.slug, story.script, story.presenterNote, story.montageGraphicText, story.graphics, story.customFieldValues] : episodeAiText(episode);
  if (!policyMatches(restricted, text).length) return;
  const permitted = episode ? actor.can('programs.manage') :
    story ? actor.can('bulletins.manage') : actor.can('news.review') && actor.can('news.approve');
  if (!permitted || author === actor.user.id) {
    throw new SyncReject('FORBIDDEN', 'تتطلب سياسة المحطة مراجعة مشرف مستقل لهذا النص قبل الاعتماد.');
  }
}

export function humanReviewReceipt(actor: User, version: number): AiReviewReceipt {
  return { byId: actor.id, byName: actor.fullName, at: new Date().toISOString(), version };
}

export function auditHumanReview(db: NewsroomDatabase, actor: User, collection: string, id: string, version: number, ip?: string) {
  // The version locates the text in the access-controlled history. Do not duplicate it in audit logs.
  recordAuditEntry(db, actor, 'AI_HUMAN_REVIEW', collection, id, 'INFO',
    'إقرار بمراجعة النص ومصادره · النسخة ' + version, ip);
}

/** Only the server carries receipts forward. A browser may mark new work, never unmark it. */
export function prepareAiReview(before: AiReviewFields | undefined, after: AiReviewFields) {
  const request = after.aiReviewVersion;
  delete after.aiReviewVersion;
  delete after.aiReview;
  if (before?.aiReview) after.aiReview = before.aiReview;
  if (before?.aiAssisted || after.aiAssisted === true) after.aiAssisted = true;
  else delete after.aiAssisted;
  return request;
}

export function enforceEpisodeAiReview(
  actor: User, before: Episode | undefined, after: Episode, version: number | undefined, live: boolean,
) {
  const request = prepareAiReview(before, after);
  if (before?.introAiAssisted && after.introScript) after.introAiAssisted = true;
  else if (!after.introScript || after.introAiAssisted !== true) delete after.introAiAssisted;
  const previous = new Map((before?.questions || []).map(q => [q.id, q]));
  if (Array.isArray(after.questions)) {
    after.questions = after.questions.map(q => previous.get(q?.id)?.aiAssisted ? { ...q, aiAssisted: true } : q);
  }
  const content = episodeAiText(after);
  if (!content.intro && !content.questions.length) {
    delete after.aiAssisted;
    delete after.aiReview;
    return;
  }
  after.aiAssisted = true;
  const changed = JSON.stringify(episodeAiText(before)) !== JSON.stringify(content);
  if (changed) delete after.aiReview;
  if (after.deletedAt) return;
  if (request !== undefined && !after.aiReview) {
    if (changed || !version || request !== version) throw new SyncReject('FORBIDDEN', AI_REVIEW_REQUIRED);
    after.aiReview = humanReviewReceipt(actor, version);
    return after.aiReview;
  }
  if (!after.aiReview && (live || ['READY_FOR_BROADCAST', 'ON_AIR'].includes(after.status) ||
      after.questions?.some(q => q.aiAssisted && q.isAsked && !previous.get(q.id)?.isAsked))) {
    throw new SyncReject('FORBIDDEN', AI_REVIEW_REQUIRED);
  }
}

/** Called inside the write transaction after ordinary permissions and sign-off policies. */
export function enforceAiReview(
  actor: User, collection: 'news' | 'bulletinStories', before: NewsItem | BulletinStory | undefined, after: NewsItem | BulletinStory,
  version: number | undefined, request: number | undefined,
) {
  if (!after.aiAssisted) return;
  let signing: boolean;
  let changed: boolean;
  if (collection === 'bulletinStories') {
    const old = before as BulletinStory | undefined;
    const next = after as BulletinStory;
    changed = !old?.aiAssisted || storyContentChanged(old, next) || old.newsUpdatedAt !== next.newsUpdatedAt ||
      old.newsId !== next.newsId || old.bulletinId !== next.bulletinId;
    signing = !!next.approvals?.some(step => !old?.approvals?.some(previous => previous.stepId === step.stepId));
    if (changed || !next.approvals?.length) delete next.aiReview;
  } else {
    const old = before as NewsItem | undefined;
    const next = after as NewsItem;
    changed = !old?.aiAssisted || reviewedContentChanged(old, next) || JSON.stringify(old.keywords) !== JSON.stringify(next.keywords);
    signing = old?.status === 'UNDER_REVIEW' && next.status === 'APPROVED';
    if (changed || !['APPROVED', 'SCHEDULED', 'PUBLISHED', 'UNPUBLISHED'].includes(next.status)) delete next.aiReview;
  }
  if (after.deletedAt) return;
  if (signing) {
    if (changed || !version || request !== version) throw new SyncReject('FORBIDDEN', AI_REVIEW_REQUIRED);
    after.aiReview = humanReviewReceipt(actor, version);
    return after.aiReview;
  }
  if (['APPROVED', 'SCHEDULED', 'PUBLISHED'].includes(after.status) && !after.aiReview) {
    throw new SyncReject('FORBIDDEN', 'أعد المادة للمراجعة قبل تعديل نص معتمد أُعدّ بمساعدة الذكاء الاصطناعي.');
  }
}
