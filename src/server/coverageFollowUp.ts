import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import { COVERAGE_FOLLOW_UP_DAYS, type CoverageFollowUp, type CoverageFollowUpChange } from '../shared/coverageFollowUp';
import { stationsOf } from '../shared/stations';
import type { NewsItem } from '../types';
import { buildAuthContext, currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageRecordAccess } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { writeNotification } from './notifications';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const id = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const scopeSchema = z.object({ userId: id, dbId: z.string().min(1).max(128), stationId: id }).strict();
const revision = z.number().int().nonnegative();
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal('subscribe'), days: z.literal(COVERAGE_FOLLOW_UP_DAYS), scope: scopeSchema, revision }).strict(),
  z.object({ action: z.literal('cancel'), scope: scopeSchema, revision }).strict(),
]);

type ChangeInput = z.infer<typeof request> & { storyId: string };
type Period = { startedAt: string; expiresAt: string; stationId: string };
type Match = { articleId: string; wireId: string; matchedAt: string };
type Subscription = { revision: number; userId: string; change: CoverageFollowUpChange; period?: Period; match?: Match };
type Access = ReturnType<typeof coverageRecordAccess>;
const reviewableStatuses = new Set(['APPROVED', 'SCHEDULED', 'PUBLISHED']);

const keyPrefix = (storyId: string) => 'coverage-follow-up:' + encodeURIComponent(storyId) + ':';
const keyFor = (storyId: string, userId: string) => keyPrefix(storyId) + userId;
const cleanText = (value: unknown) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 300) : undefined;
const parse = (value: string | null): Subscription | undefined => value ? JSON.parse(value) : undefined;
function unavailable(): never {
  throw new BusinessWriteError(404, 'التغطية غير متاحة.');
}

function visibleStory(db: NewsroomDatabase, access: Access, storyId: string) {
  const row = db.getRow('stories', storyId);
  if (!access.canRead('stories', row)) return unavailable();
  const station = stationsOf(access.settings).find(candidate => candidate.id === row.d.stationId);
  return { row, station };
}

function evidenceFor(db: NewsroomDatabase, access: Access, story: EntityRow, article: EntityRow | null) {
  if (!access.canRead('news', article) || article.d.storyId !== story.id || article.d.stationId !== story.d.stationId ||
      !reviewableStatuses.has(article.d.status) || !id.safeParse(article.d.wireId).success) return;
  const wire = db.getRow('wires', article.d.wireId);
  if (!access.canRead('wires', wire)) return;
  const articleTitle = cleanText(article.d.title);
  const title = cleanText(wire.d.title);
  const source = cleanText(wire.d.sourceName);
  if (articleTitle && title && source) return { articleId: article.id, articleTitle, wireId: wire.id, title, source };
}

function present(db: NewsroomDatabase, auth: AuthContext, access: Access, story: ReturnType<typeof visibleStory>,
    current: Subscription | undefined, now: string): CoverageFollowUp {
  const result: CoverageFollowUp = { storyId: story.row.id, scope: { userId: auth.user.id, dbId: db.dbId, stationId: story.station?.id },
    revision: current?.revision ?? 0, status: 'unavailable' };
  if (!story.station) return result;
  result.station = story.station.name;
  if (!current?.period || current.period.stationId !== story.station.id) return { ...result, status: 'idle' };
  const { startedAt, expiresAt } = current.period;
  const period = { ...result, startedAt, expiresAt };
  if (!current.match) return { ...period, status: expiresAt <= now ? 'expired' : 'active' };
  const { articleId, wireId, matchedAt } = current.match;
  const evidence = evidenceFor(db, access, story.row, db.getRow('news', articleId));
  return { ...period, status: 'matched', evidence: evidence?.wireId === wireId ? { ...evidence, matchedAt } : undefined };
}

/** Subscription changes and delivery serialize by coverage on the normal business writer. */
export function changeCoverageFollowUp({ db, auth }: { db: NewsroomDatabase; auth: AuthContext }, input: ChangeInput) {
  db.serializeEditLock(keyPrefix(input.storyId));
  const access = coverageRecordAccess(db, auth);
  const story = visibleStory(db, access, input.storyId);
  const key = keyFor(input.storyId, auth.user.id);
  const current = parse(db.getMeta(key));
  const now = new Date().toISOString();
  const result = present(db, auth, access, story, current, now);
  if (input.scope.userId !== auth.user.id || input.scope.dbId !== db.dbId || input.scope.stationId !== story.station?.id) {
    throw new BusinessWriteError(409, 'تغيّرت جلسة المتابعة. أعد تحميل التغطية.');
  }
  if (!story.station) throw new BusinessWriteError(409, 'اربط التغطية بمحطة متاحة أولًا.');
  const change: CoverageFollowUpChange = input.action === 'cancel' ? { action: 'cancel' } : { action: 'subscribe', days: input.days };
  if (input.revision !== result.revision) {
    if (input.revision + 1 === result.revision && JSON.stringify(current?.change) === JSON.stringify(change)) return result;
    throw new BusinessWriteError(409, 'تغيّر الاشتراك. أعد قراءة حالته.');
  }
  if ((input.action === 'subscribe' && result.status === 'active') || (input.action === 'cancel' && !current?.period)) return result;
  const next: Subscription = { revision: result.revision + 1, userId: auth.user.id, change };
  if (input.action === 'subscribe') {
    next.period = { stationId: story.station.id, startedAt: now, expiresAt: new Date(Date.parse(now) + input.days * 86_400_000).toISOString() };
  }
  db.setMeta(key, JSON.stringify(next));
  return present(db, auth, access, story, next, now);
}

/** Only an approval or a new recorded wire/coverage link on an approved article triggers a check. */
export function alertCoverageFollowers(db: NewsroomDatabase, previous: NewsItem | null, article: EntityRow) {
  const { d: news } = article;
  if (article.deleted || news.deletedAt || news.status !== 'APPROVED' || !id.safeParse(news.storyId).success || !id.safeParse(news.wireId).success ||
      (previous && reviewableStatuses.has(previous.status) && previous.storyId === news.storyId && previous.wireId === news.wireId)) return;

  db.serializeEditLock(keyPrefix(news.storyId));
  const story = db.getRow('stories', news.storyId);
  if (!story || story.d.deletedAt || !story.d.stationId || story.d.stationId !== news.stationId) return;
  const now = new Date().toISOString();
  for (const item of db.listMetadataWithPrefix(keyPrefix(story.id))) {
    const current = parse(item.value);
    if (!current?.period || current.match || current.period.expiresAt <= now || current.period.stationId !== story.d.stationId) continue;
    const user = db.getRow('users', current.userId)?.d;
    if (!user || user.isActive === false || user.deletedAt) continue;
    const access = coverageRecordAccess(db, buildAuthContext(db, user, ''));
    if (!access.canRead('stories', story)) continue;
    const evidence = evidenceFor(db, access, story, article);
    if (!evidence) continue;
    // Inbox history contains no source, article or station details that could outlive access.
    writeNotification(db, { userId: current.userId, title: 'تحديث على تغطية تتابعها',
      message: 'اعتُمد خبر مرتبط بمادة مصدر. افتح غرفة عمليات التغطية لمراجعة التحديث.',
      category: 'news', inAppOnly: true, linkUrl: '/stories' });
    db.setMeta(item.key, JSON.stringify({ ...current, match: { articleId: evidence.articleId, wireId: evidence.wireId, matchedAt: now } }));
  }
}

export function coverageFollowUpRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get('/:storyId/follow-up', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const storyId = id.safeParse(req.params.storyId);
    if (!storyId.success) return unavailable();
    const data = db.transaction(() => {
      const auth = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      if (!auth) return unavailable();
      const access = coverageRecordAccess(db, auth);
      const story = visibleStory(db, access, storyId.data);
      const current = parse(db.getMeta(keyFor(storyId.data, auth.user.id)));
      return present(db, auth, access, story, current, new Date().toISOString());
    });
    res.json({ data });
  });
  router.post('/:storyId/follow-up', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const storyId = id.safeParse(req.params.storyId);
    const input = request.safeParse(req.body);
    if (!storyId.success || !input.success) throw new BusinessWriteError(400, 'طلب متابعة غير صالح.');
    const data = await sync.runBusiness(req.auth!, { kind: 'changeCoverageFollowUp', input: { storyId: storyId.data, ...input.data } }, req.ip);
    res.json({ data });
  });
  return router;
}
