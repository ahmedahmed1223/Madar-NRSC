import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { recordedNewsDate, recordedWireDates } from '../shared/coverageSourceDate';
import { EPISODE_RESEARCH_REFERENCE_LIMIT, EPISODE_RESEARCH_TOPIC_LIMIT, type EpisodeResearch, type EpisodeResearchArticle, type EpisodeResearchGap, type EpisodeResearchSource } from '../shared/episodeResearch';
import { plainText } from '../shared/newsWorkflow';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { stationsOf } from '../shared/stations';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageRecordAccess, coverageWireForArticle } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';

const maxReferenceLookups = 48;
const validId = (value: unknown): value is string =>
  typeof value === 'string' && ENTITY_ID_PATTERN.test(value) && value !== '.' && value !== '..';
const id = z.string().refine(validId);
const field = (value: unknown, max: number) => typeof value === 'string'
  ? plainText(value.slice(0, 16_000)).slice(0, max).trim() || undefined : undefined;
const link = (screen: 'news' | 'episodes' | 'wires', id: string) => '/' + screen + '/' + encodeURIComponent(id);
const linkIds = (value: unknown) => Array.isArray(value) ? value.slice(0, maxReferenceLookups).filter(validId) : [];

type Access = ReturnType<typeof coverageRecordAccess>;
type Station = string | null | false;

function declaredStation(...values: unknown[]): Station {
  const declared = values.filter(value => value !== undefined && value !== null && value !== '');
  if (!declared.length) return null;
  return validId(declared[0]) && declared.every(value => value === declared[0]) ? declared[0] : false;
}

function inScope(auth: AuthContext, access: Access, station: Station): station is string | null {
  return station !== false && (!station || stationsOf(access.settings).some(item => item.id === station)) &&
    stationBindingVisible(auth, station, access.settings);
}

function sourceFor(db: NewsroomDatabase, auth: AuthContext, access: Access, article: {
  wireId?: unknown; sourceId?: unknown;
}, mayOpenWires: boolean): EpisodeResearchSource | undefined {
  const wire = mayOpenWires ? coverageWireForArticle(db, access, article) : undefined;
  if (wire && inScope(auth, access, declaredStation(wire.d.stationId, wire.d.ownerStationId))) {
    const title = field(wire.d.title, 300);
    const name = field(wire.d.sourceName, 160);
    if (title && name) return { kind: 'wire', id: wire.id, title, name, path: link('wires', wire.id), ...recordedWireDates(wire.d) };
  }
  const catalog = validId(article.sourceId) ? db.getRow('sources', article.sourceId) : null;
  if (access.canRead('sources', catalog)) {
    const station = declaredStation(catalog.d.stationId, catalog.d.ownerStationId);
    if (!inScope(auth, access, station) || !moduleAllowed(auth, 'news', station ?? undefined)) return;
    const name = field(catalog.d.name, 160);
    if (name) return { kind: 'catalog', name };
  }
}

function topicLinks(value: unknown) {
  const topics = new Map<string, { id: string; title: string; articleIds: string[]; complete: boolean }>();
  if (!Array.isArray(value)) return topics;
  for (const entry of value.slice(0, EPISODE_RESEARCH_TOPIC_LIMIT)) {
    const title = field(entry?.title, 260);
    if (title && validId(entry?.id) && !topics.has(entry.id)) {
      topics.set(entry.id, { id: entry.id, title, articleIds: [...new Set(linkIds(entry.newsIds))],
        complete: !Array.isArray(entry.newsIds) || entry.newsIds.length <= maxReferenceLookups });
    }
  }
  return topics;
}

function linkedArticles(db: NewsroomDatabase, auth: AuthContext, access: Access, ids: string[], mayOpenWires: boolean) {
  const articles: EpisodeResearchArticle[] = [];
  const checkedIds = new Set<string>();
  for (const articleId of ids) {
    checkedIds.add(articleId);
    const article = db.getRow('news', articleId);
    if (!access.canRead('news', article)) continue;
    const station = declaredStation(article.d.stationId, article.d.ownerStationId);
    if (!inScope(auth, access, station) || !moduleAllowed(auth, 'news', station ?? undefined)) continue;
    const title = field(article.d.title, 300);
    if (!title) continue;
    articles.push({ id: article.id, title, path: link('news', article.id),
      eventDate: recordedNewsDate(article.d.eventDate), publicationDate: recordedNewsDate(article.d.publishDate),
      source: sourceFor(db, auth, access, article.d, mayOpenWires) });
    if (articles.length === EPISODE_RESEARCH_REFERENCE_LIMIT) break;
  }
  return { articles, checkedIds };
}

function gapsFor(brief: EpisodeResearch['episode']['brief'], articles: EpisodeResearchArticle[],
    topicsWithoutVisibleNews: string[]): EpisodeResearchGap[] {
  const gaps: EpisodeResearchGap[] = [];
  if (!brief) gaps.push({ kind: 'missing-brief' });
  if (!articles.length) gaps.push({ kind: 'no-visible-news' });
  const articleChecks = {
    'missing-event-date': (article: EpisodeResearchArticle) => !article.eventDate,
    'missing-publication-date': (article: EpisodeResearchArticle) => !article.publicationDate,
    'missing-source-record': (article: EpisodeResearchArticle) => article.source?.kind !== 'wire',
  } as const;
  for (const kind of Object.keys(articleChecks) as Array<keyof typeof articleChecks>) {
    const articleIds = articles.filter(articleChecks[kind]).map(article => article.id);
    if (articleIds.length) gaps.push({ kind, articleIds });
  }
  if (topicsWithoutVisibleNews.length) gaps.push({ kind: 'topic-without-visible-news', topicIds: topicsWithoutVisibleNews });
  return gaps;
}

export function episodeProgrammeAiAccess(db: NewsroomDatabase, auth: AuthContext, episodeId: string) {
  const role = findUserRole(auth.user, auth.roles);
  const opens = (screen: string) => canOpenScreen(screen, role, auth.can, auth.user.role === 'SUPER_ADMIN');
  if (!opens('programmes-preparation')) return;
  const access = coverageRecordAccess(db, auth);
  const episode = db.getRow('episodes', episodeId);
  if (!access.canRead('episodes', episode)) return;
  const programId = episode.d.programId;
  const program = validId(programId) ? db.getRow('programs', programId) : null;
  if (programId && (!program || program.deleted || program.d?.deletedAt)) return;
  const station = declaredStation(episode.d.stationId, episode.d.ownerStationId, program?.d.stationId, program?.d.ownerStationId);
  if (!inScope(auth, access, station) || !moduleAllowed(auth, 'programmeAi', station ?? undefined)) return;
  return { access, episode, station, opens };
}

function readResearch(db: NewsroomDatabase, auth: AuthContext, episodeId: string): EpisodeResearch | undefined {
  const granted = episodeProgrammeAiAccess(db, auth, episodeId);
  if (!granted) return;
  const { access, episode, opens } = granted;
  const title = field(episode.d.title, 300);
  if (!title) return;

  const newsAccess = opens('news') && moduleAllowed(auth, 'news');
  const allTopics = [...topicLinks(episode.d.topics).values()];
  const ids = [...new Set([...linkIds(episode.d.linkedNewsIds), ...allTopics.flatMap(topic => topic.articleIds)])].slice(0, maxReferenceLookups);
  const { articles, checkedIds } = linkedArticles(db, auth, access, newsAccess ? ids : [], opens('wires'));
  const visibleIds = new Set(articles.map(article => article.id));
  const topics = allTopics.map(({ id, title, articleIds }) => ({ id, title, articleIds: articleIds.filter(id => visibleIds.has(id)) }));
  const topicsWithoutVisibleNews = newsAccess ? allTopics.filter(topic => topic.complete &&
    topic.articleIds.every(id => checkedIds.has(id) && !visibleIds.has(id))).map(topic => topic.id) : [];
  const idea = field(episode.d.brief?.idea, 700);
  const angle = field(episode.d.brief?.angle, 500);
  const brief = idea || angle ? { idea, angle } : undefined;
  return { scope: { userId: auth.user.id, dbId: db.dbId },
    episode: { id: episode.id, title, path: link('episodes', episode.id), version: episode.v, brief },
    topics, articles, gaps: gapsFor(brief, articles, topicsWithoutVisibleNews), newsAccess, archive: 'separate-rights-check' };
}

export function episodeResearchRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.get('/:episodeId/research', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const episodeId = id.safeParse(req.params.episodeId);
    if (!episodeId.success || Object.keys(req.query).length) throw new BusinessWriteError(400, 'اختر حلقة محفوظة لعرض مراجعها.');
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      return actor && readResearch(db, actor, episodeId.data);
    });
    if (!data) throw new BusinessWriteError(404, 'ملف بحث الحلقة غير متاح.');
    res.json({ data });
  });
  return router;
}
