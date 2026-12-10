import { Router } from 'express';
import sanitizeHtml from 'sanitize-html';
import { z } from 'zod';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { COVERAGE_CITATION_LIMIT, COVERAGE_QUOTE_LIMIT, type ClaimComparison, type ClaimComparisonCitation, type ClaimComparisonPrepared, type ClaimSourceOption } from '../shared/coverageClaimComparison';
import { COVERAGE_REVIEW_ARTICLE_LIMIT } from '../shared/coverageResearch';
import { recordedNewsDate } from '../shared/coverageSourceDate';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageLinkedArticle, coverageRecordAccess, coverageWireForArticle } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { BusinessWriteError } from './postgres/businessCommands';

const id = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const version = z.number().int().positive();
const quote = z.string().min(1).max(COVERAGE_QUOTE_LIMIT);
const citation = z.object({
  articleId: id, wireId: id, version, quote, relation: z.enum(['supports', 'contradicts', 'unclear']),
  reason: z.string().trim().max(220).optional(),
}).strict();
const request = z.discriminatedUnion('action', [
  z.object({ action: z.literal('prepare'), articleId: id, evidenceArticleIds: z.array(id).max(COVERAGE_REVIEW_ARTICLE_LIMIT) }).strict(),
  z.object({
    action: z.literal('compare'), articleId: id, articleVersion: version, claim: quote, reviewed: z.boolean(),
    scope: z.object({ userId: id, dbId: z.string().min(1).max(128) }).strict(),
    evidence: z.array(citation).max(COVERAGE_CITATION_LIMIT),
  }).strict(),
]);

type Access = ReturnType<typeof coverageRecordAccess>;
type Request = z.infer<typeof request>;
const sentenceBoundaries = new Intl.Segmenter('ar', { granularity: 'sentence' });
const textLimit = 120_000;
const escaped: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"' };
const label = (value: unknown) => typeof value === 'string' ? value.trim().slice(0, 260) : '';
const canJudge = (auth: AuthContext) => auth.can('news.review') || auth.can('news.approve') || auth.can('news.edit_any');

function articleBodyText(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > textLimit) return;
  return sanitizeHtml(value, {
    allowedTags: ['p', 'br', 'div', 'li', 'h1', 'h2', 'h3', 'blockquote'], allowedAttributes: {},
  }).replace(/<br\s*\/?\s*>|<\/(?:p|div|li|h[1-3]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&(amp|lt|gt|quot);/g, (entity, key) => escaped[key] ?? entity);
}

function storedExcerpts(...values: unknown[]): string[] {
  const excerpts = new Set<string>();
  for (const value of values) {
    if (typeof value !== 'string' || value.length > textLimit) continue;
    for (const { segment } of sentenceBoundaries.segment(value)) {
      const text = segment.trim();
      if (text.length >= 8 && text.length <= COVERAGE_QUOTE_LIMIT) excerpts.add(text);
      if (excerpts.size === 12) return [...excerpts];
    }
  }
  return [...excerpts];
}

function sourceFor(db: NewsroomDatabase, access: Access, storyId: string, articleId: string): ClaimSourceOption | undefined {
  const article = coverageLinkedArticle(db, access, storyId, articleId);
  if (!article) return;
  const wire = coverageWireForArticle(db, access, article.d);
  if (!wire) return;
  const source = label(wire.d.sourceName);
  const title = label(wire.d.title);
  const excerpts = storedExcerpts(wire.d.summary, wire.d.title);
  if (source && title && excerpts.length) {
    const recorded = recordedNewsDate(wire.d.publishedAt);
    const retrieval = recordedNewsDate(wire.d.fetchedAt);
    const manual = wire.d.manual === true;
    // Undated or future-dated RSS items may use the retrieval timestamp as their stored publication time.
    const date = !manual && recorded?.value === retrieval?.value ? undefined : recorded;
    return { articleId, wireId: wire.id, version: wire.v, source, title, excerpts, date,
      dateKind: manual ? 'observed' : 'published', retrievedAt: date ? undefined : retrieval };
  }
}

function stale(): never {
  throw new BusinessWriteError(409, 'تغيّر النص أو نطاق المصدر. استرجع الاقتباسات وأعد المقارنة.', 'COVERAGE_COMPARISON_STALE');
}

function inspect(db: NewsroomDatabase, auth: AuthContext, storyId: string, input: Request): ClaimComparisonPrepared | ClaimComparison {
  const access = coverageRecordAccess(db, auth);
  const story = db.getRow('stories', storyId);
  const article = coverageLinkedArticle(db, access, storyId, input.articleId);
  if (!access.canRead('stories', story) || !article) throw new BusinessWriteError(404, 'الخبر أو التغطية غير متاحين.');
  const scope = { userId: auth.user.id, dbId: db.dbId };
  const claim = { articleId: article.id, title: label(article.d.title) || 'الخبر المرتبط',
    eventDate: recordedNewsDate(article.d.eventDate) };
  const excerpts = storedExcerpts(article.d.title, article.d.summary, articleBodyText(article.d.content));

  if (input.action === 'prepare') {
    const sources = new Map<string, ClaimSourceOption>();
    for (const articleId of new Set(input.evidenceArticleIds)) {
      const candidate = sourceFor(db, access, storyId, articleId);
      if (candidate && !sources.has(candidate.wireId)) sources.set(candidate.wireId, candidate);
    }
    return { storyId, scope, canJudge: canJudge(auth), claim: { ...claim, version: article.v, excerpts }, sources: [...sources.values()] };
  }

  if (input.scope.userId !== scope.userId || input.scope.dbId !== scope.dbId ||
      input.articleVersion !== article.v || !excerpts.includes(input.claim) ||
      new Set(input.evidence.map(item => item.wireId)).size !== input.evidence.length) return stale();

  const evidence = input.evidence.map((item): ClaimComparisonCitation => {
    const source = sourceFor(db, access, storyId, item.articleId);
    if (!source || source.wireId !== item.wireId || source.version !== item.version || !source.excerpts.includes(item.quote)) return stale();
    if (item.relation !== 'unclear') {
      if (!canJudge(auth)) throw new BusinessWriteError(403, 'يتطلب تقييم الدلالة صلاحية مراجعة الأخبار.');
      if (!input.reviewed || !source.date || !item.reason || item.reason.length < 12 ||
          (item.relation === 'contradicts' && item.quote === input.claim)) {
        throw new BusinessWriteError(400, 'يتطلب الحكم اقتباسًا مؤرّخًا ودلالة صريحة راجعها المحرر مع بيان السبب.');
      }
    }
    return { articleId: source.articleId, wireId: source.wireId, title: source.title, source: source.source,
      date: source.date, dateKind: source.dateKind, retrievedAt: source.retrievedAt, quote: item.quote, relation: item.relation, reason: item.relation === 'unclear' ? undefined : item.reason };
  });
  const status = !evidence.length ? 'insufficient'
    : evidence.some(item => item.relation === 'contradicts') ? 'conflicting'
    : evidence.some(item => item.relation === 'unclear') ? 'needs-verification' : 'supported';
  return { storyId, scope, status, claim: { ...claim, quote: input.claim }, evidence };
}

export function coverageClaimComparisonRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.post('/:storyId/claim-comparison', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const storyId = id.safeParse(req.params.storyId);
    const input = request.safeParse(req.body);
    if (!storyId.success || !input.success) throw new BusinessWriteError(400, 'طلب مقارنة غير صالح.');
    const data = db.transaction(() => {
      const auth = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      if (!auth) throw new BusinessWriteError(404, 'التغطية غير متاحة.');
      return inspect(db, auth, storyId.data, input.data);
    });
    res.json({ data });
  });
  return router;
}
