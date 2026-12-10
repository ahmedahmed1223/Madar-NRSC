import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { foldArabic } from '../shared/arabicSearch';
import { ENTITY_ID_PATTERN, SINGLETON_ID, type CollectionName, type EntityRow } from '../shared/collections';
import { COVERAGE_RELATION_KIND, type CoverageRelation, type CoverageRelations } from '../shared/coverageRelations';
import type { Story } from '../types';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { canRead } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const storyId = z.string().regex(ENTITY_ID_PATTERN).refine(id => id !== '.' && id !== '..');
const confirmation = z.object({
  scope: z.object({ userId: storyId, dbId: z.string().min(1).max(128) }).strict(),
  sourceVersion: z.number().int().positive(),
  targetId: storyId,
  targetVersion: z.number().int().positive(),
}).strict();

type ConfirmInput = z.infer<typeof confirmation> & { storyId: string };
type StoryRow = EntityRow & { d: Story };
interface SavedRelation {
  storyIds: [string, string];
  keywords: string[];
}

function unavailable(): never {
  throw new BusinessWriteError(404, 'التغطية غير متاحة.');
}

function stale(): never {
  throw new BusinessWriteError(409, 'تغيّرت التغطية أو الأدلة. أعد فحص العلاقات.', 'COVERAGE_RELATION_STALE');
}

const mayConfirm = (auth: AuthContext) => auth.can('news.create') || auth.can('news.edit_any');

function storyAccess(db: NewsroomDatabase, auth: AuthContext) {
  const settings = db.getRow('settings', SINGLETON_ID)?.d;
  const lookup = (collection: CollectionName, id: string) =>
    collection === 'settings' && id === SINGLETON_ID ? settings : db.getRow(collection, id)?.d;
  return (row: EntityRow | null): row is StoryRow =>
    !!row && !row.d?.deletedAt && typeof row.d?.title === 'string' && canRead(auth, 'stories', row.d, lookup);
}

function keywordsOf(value: unknown): Map<string, string> {
  const keywords = new Map<string, string>();
  if (!Array.isArray(value)) return keywords;
  for (const word of value.slice(0, 50)) {
    if (typeof word !== 'string' || word.length < 3 || word.length > 80) continue;
    const label = word.trim();
    const key = foldArabic(label);
    if (key.length >= 3 && !keywords.has(key)) keywords.set(key, label);
  }
  return keywords;
}

function evidence(source: Map<string, string>, target: Story): string[] {
  const targetWords = keywordsOf(target.keywords);
  return [...source].flatMap(([key, label]) => targetWords.has(key) ? [label] : []).slice(0, 6);
}

function projection(target: StoryRow, keywords: string[]): CoverageRelation {
  return { kind: COVERAGE_RELATION_KIND, storyId: target.id, title: target.d.title, keywords };
}

function readCoverageRelations(db: NewsroomDatabase, auth: AuthContext, id: string): CoverageRelations {
  const visible = storyAccess(db, auth);
  const source = db.getRow('stories', id);
  if (!visible(source)) return unavailable();
  const saved = db.listCollection('storyRelations').flatMap(row => {
    const relation = row.d as SavedRelation;
    if (!Array.isArray(relation?.storyIds) || !relation.storyIds.includes(id) || !Array.isArray(relation.keywords)) return [];
    const otherId = relation.storyIds.find(storyId => storyId !== id);
    const target = otherId ? db.getRow('stories', otherId) : null;
    return visible(target) ? [projection(target, relation.keywords)] : [];
  });
  const savedIds = new Set(saved.map(relation => relation.storyId));
  const sourceWords = keywordsOf(source.d.keywords);
  const suggestions = sourceWords.size < 2 ? [] : db.listCollection('stories').flatMap(row => {
    if (row.id === id || savedIds.has(row.id) || !visible(row)) return [];
    const keywords = evidence(sourceWords, row.d);
    return keywords.length >= 2 ? [{ ...projection(row, keywords), version: row.v }] : [];
  });
  suggestions.sort((a, b) => b.keywords.length - a.keywords.length || a.storyId.localeCompare(b.storyId));
  return { storyId: id, sourceVersion: source.v, scope: { userId: auth.user.id, dbId: db.dbId },
    canConfirm: mayConfirm(auth), saved, suggestions: suggestions.slice(0, 5) };
}

/** The business dispatcher runs this in the current actor's writer transaction. */
export function confirmCoverageRelation({ db, auth }: { db: NewsroomDatabase; auth: AuthContext }, input: ConfirmInput): CoverageRelation {
  if (input.scope.dbId !== db.dbId || input.scope.userId !== auth.user.id) return stale();
  const storyIds = [input.storyId, input.targetId].sort();
  const id = createHash('sha256').update(JSON.stringify(storyIds)).digest('hex');
  db.serializeEditLock('coverage-relation:' + id);

  const visible = storyAccess(db, auth);
  const source = db.getRow('stories', input.storyId);
  const target = db.getRow('stories', input.targetId);
  if (!visible(source) || !visible(target) || source.id === target.id) return unavailable();
  if (!mayConfirm(auth)) throw new BusinessWriteError(403, 'اعتماد العلاقة يتطلب صلاحية تحرير التغطيات.');
  if (source.v !== input.sourceVersion || target.v !== input.targetVersion) return stale();

  const existing = db.getRow('storyRelations', id);
  if (existing) return projection(target, (existing.d as SavedRelation).keywords);
  const keywords = evidence(keywordsOf(source.d.keywords), target.d);
  if (keywords.length < 2) return stale();
  db.writeRow('storyRelations', id, {
    id, storyIds, kind: COVERAGE_RELATION_KIND, keywords,
    createdAt: new Date().toISOString(), createdById: auth.user.id,
  }, 0, auth.user.id);
  return projection(target, keywords);
}

export function coverageRelationsRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get('/:storyId/relationships', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = storyId.safeParse(req.params.storyId);
    if (!id.success) return unavailable();
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      return actor ? readCoverageRelations(db, actor, id.data) : unavailable();
    });
    res.json({ data });
  });
  router.post('/:storyId/relationships', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const id = storyId.safeParse(req.params.storyId);
    const request = confirmation.safeParse(req.body);
    if (!id.success || !request.success) throw new BusinessWriteError(400, 'طلب اعتماد العلاقة غير صالح.');
    const data = await sync.runBusiness(req.auth!, { kind: 'confirmCoverageRelation', input: { storyId: id.data, ...request.data } }, req.ip);
    res.json({ data });
  });
  return router;
}
