import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { COVERAGE_REVIEW_ARTICLE_LIMIT, type CoverageResearch, differentDates, type CoverageResearchGap, type CoverageResearchSource } from '../shared/coverageResearch';
import { recordedNewsDate } from '../shared/coverageSourceDate';
import { stationTimeZone } from '../shared/dates';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageLinkedArticle, coverageRecordAccess, coverageWireForArticle } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';

const id = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const request = z.object({ articleIds: z.array(id).max(COVERAGE_REVIEW_ARTICLE_LIMIT) }).strict();

const field = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) || undefined : undefined;

function sourceForArticle(db: NewsroomDatabase, access: ReturnType<typeof coverageRecordAccess>, article: {
  wireId?: unknown; sourceId?: unknown;
}): CoverageResearchSource | undefined {
  const wire = coverageWireForArticle(db, access, article);
  if (wire) {
    const title = field(wire.d?.title, 300);
    const name = field(wire.d?.sourceName, 160);
    if (title && name) return { kind: 'wire', id: wire.id, title, name };
  }
  const source = typeof article.sourceId === 'string' && ENTITY_ID_PATTERN.test(article.sourceId) ? db.getRow('sources', article.sourceId) : null;
  const name = access.canRead('sources', source) ? field(source.d?.name, 160) : undefined;
  if (name) return { kind: 'catalog', name };
}

function reviewCoverage(db: NewsroomDatabase, auth: AuthContext, storyId: string, articleIds: string[]): CoverageResearch | null {
  const access = coverageRecordAccess(db, auth);
  const story = db.getRow('stories', storyId);
  const title = access.canRead('stories', story) ? field(story.d?.title, 300) : undefined;
  if (!story || !title) return null;
  const description = field(story.d?.description, 1200);
  const location = field(story.d?.locationName, 160);
  const timeZone = stationTimeZone(access.settings?.defaultTimezone) || 'UTC';
  // IDs from the coverage workspace are hints only. Scope and the stored coverage link are checked again.
  const articles = [...new Set(articleIds)].flatMap(articleId => {
    const row = coverageLinkedArticle(db, access, storyId, articleId);
    if (!row) return [];
    const articleTitle = field(row.d?.title, 300);
    const responsible = field(row.d.deskAssignment?.userName, 160) || field(row.d.editorName, 160) || field(row.d.authorName, 160);
    return articleTitle ? [{ id: row.id, title: articleTitle, eventDate: recordedNewsDate(row.d.eventDate),
      ...(responsible && { responsible }),
      source: sourceForArticle(db, access, row.d) }] : [];
  });

  const gaps: CoverageResearchGap[] = [];
  if (!description) gaps.push({ kind: 'missing-brief', articleIds: [] });
  if (!location) gaps.push({ kind: 'missing-location', articleIds: [] });
  if (!articles.length) gaps.push({ kind: 'no-articles', articleIds: [] });
  const eventDates = articles.filter(article => !article.eventDate).map(article => article.id);
  if (eventDates.length) gaps.push({ kind: 'missing-event-date', articleIds: eventDates });
  const sourceRecords = articles.filter(article => article.source?.kind !== 'wire').map(article => article.id);
  if (sourceRecords.length) gaps.push({ kind: 'missing-source-record', articleIds: sourceRecords });
  const discordant = differentDates(articles, timeZone);
  if (discordant.length) gaps.push({ kind: 'different-dates', articleIds: discordant });
  const angles: CoverageResearch['angles'] = [];
  if (articles.length) angles.push('context');
  if (location) angles.push('field');
  if (description || articles.length) angles.push('human');
  return { storyId, scope: { userId: auth.user.id, dbId: db.dbId }, timeZone, context: { title, description, location },
    articles, gaps, angles };
}

export function coverageResearchRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.post('/:storyId/editorial-review', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const storyId = id.safeParse(req.params.storyId);
    const input = request.safeParse(req.body);
    if (!storyId.success || !input.success) throw new BusinessWriteError(400, 'طلب مراجعة التغطية غير صالح.');
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      return actor && reviewCoverage(db, actor, storyId.data, input.data.articleIds);
    });
    if (!data) throw new BusinessWriteError(404, 'التغطية غير متاحة.');
    res.json({ data });
  });
  return router;
}
