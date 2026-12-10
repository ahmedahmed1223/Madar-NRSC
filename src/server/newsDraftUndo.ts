import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN, isLockActive, lockIdFor, SINGLETON_ID, type CollectionName } from '../shared/collections';
import type { AuthContext } from './auth';
import { currentBusinessActor, requireAuth } from './auth';
import { NEWS_DRAFT_TITLE_UNDO_DEFAULT_MINUTES, NEWS_DRAFT_TITLE_UNDO_MAX_MINUTES } from '../shared/editorialStylebook';
import { makeNewsSlug } from '../shared/newsWorkflow';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, POLICIES } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const scope = z.strictObject({
  userId: z.string().regex(ENTITY_ID_PATTERN),
  dbId: z.string().min(1).max(128),
});
const request = z.strictObject({
  expectedRevision: z.number().int().min(2).max(Number.MAX_SAFE_INTEGER),
  sourceRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  requestId: z.uuid(),
  scope: scope.optional(),
});
type Input = z.infer<typeof request> & { newsId: string };
type CandidateInput = Omit<Input, 'requestId' | 'scope'>;
type Receipt = { newsId: string; sourceRevision: number; expectedRevision: number; revision: number; compensatedAt: string };
function undoPolicy(db: NewsroomDatabase) {
  const configured = db.getRow('settings', SINGLETON_ID)?.d.editorialPublishing?.draftTitleUndo;
  const minutes = configured?.windowMinutes ?? NEWS_DRAFT_TITLE_UNDO_DEFAULT_MINUTES;
  return {
    requiresScope: configured !== undefined,
    enabled: (configured?.enabled ?? (process.env.MADAR_NEWS_DRAFT_UNDO === '1')) &&
      Number.isInteger(minutes) && minutes >= 1 && minutes <= NEWS_DRAFT_TITLE_UNDO_MAX_MINUTES,
    windowMs: minutes * 60_000,
  };
}
const unavailable = (): never => { throw new BusinessWriteError(404, 'التراجع عن عنوان هذه المسودة غير متاح'); };
const conflict = (): never => { throw new BusinessWriteError(409, 'لا يمكن التراجع عن هذا التعديل؛ راجع النسخة الحالية للمسودة', 'DRAFT_UNDO_CONFLICT'); };
function titleRestoration(newsId: string, before: Record<string, unknown>, after: Record<string, unknown>) {
  const { title: previousTitle, slug: previousSlug, updatedAt: _previousTime, ...previous } = before;
  const { title: currentTitle, slug: currentSlug, updatedAt: _currentTime, ...current } = after;
  if (typeof previousTitle !== 'string' || !previousTitle.trim() || typeof currentTitle !== 'string' ||
    previousTitle === currentTitle || !isDeepStrictEqual(previous, current)) return null;
  if (currentSlug === previousSlug) return { title: previousTitle };
  if (currentSlug !== makeNewsSlug(currentTitle, newsId)) return null;
  return { title: previousTitle, slug: previousSlug };
}
const isolatedDraft = (value: Record<string, unknown>) => value.status === 'DRAFT' && !value.deletedAt &&
  !value.publishDate && !value.publishedById && !value.scheduledDate && !value.approvedAt && !value.approvedById &&
  !value.isBreaking && !value.breakingRequest && !value.storyId && !value.messageOrigin;

function requireOwnIsolatedDraft(db: NewsroomDatabase, auth: AuthContext, newsId: string) {
  const row = db.getRow('news', newsId);
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  if (!row || row.d.authorId !== auth.user.id || !auth.can('news.view') ||
    !auth.can('news.edit_own') && !auth.can('news.edit_any') || !moduleAllowed(auth, 'news') ||
    !canRead(auth, 'news', row.d, lookup)) return unavailable();
  if (!isolatedDraft(row.d)) return conflict();
  return row;
}

function eligibleTitleCompensation(db: NewsroomDatabase, auth: AuthContext, input: CandidateInput,
  row: ReturnType<typeof requireOwnIsolatedDraft>) {
  const { newsId, sourceRevision, expectedRevision } = input;
  if (row.v !== expectedRevision || sourceRevision !== expectedRevision - 1) return conflict();
  const lineageKey = 'news-draft-title-undo.head.v1.' + newsId;
  if (db.getMeta(lineageKey) === String(expectedRevision)) return conflict();
  const now = new Date();
  const lock = db.getRow('editLocks', lockIdFor('news', newsId))?.d;
  if ((isLockActive(lock) && lock.userId !== auth.user.id) ||
    (lock?.revokedAt && lock.userId === auth.user.id && now.getTime() - Date.parse(lock.revokedAt) < 120_000)) return conflict();
  const history = db.listHistory('news', newsId);
  const prior = history[0];
  // Require an unbroken, never-published history; if older revisions were pruned, fail closed.
  if (!prior || prior.version !== sourceRevision || prior.changedBy !== auth.user.id ||
    history.length !== sourceRevision || history.some((version, index) =>
      version.version !== sourceRevision - index || !isolatedDraft(version.data))) return conflict();
  const restore = titleRestoration(newsId, prior.data, row.d);
  if (!restore) return conflict();
  const changedAt = Date.parse(prior.changedAt);
  const expiresAt = changedAt + undoPolicy(db).windowMs;
  if (!Number.isFinite(changedAt) || changedAt > now.getTime() || now.getTime() > expiresAt) return conflict();
  if (db.listCollection('bulletinStories').some(item => item.d.newsId === newsId) ||
    db.listCollection('episodes').some(item => Array.isArray(item.d.rundown) &&
      item.d.rundown.some((segment: { newsId?: string }) => segment?.newsId === newsId))) return conflict();

  const compensatedAt = now.toISOString();
  const after = { ...row.d, ...restore, updatedAt: compensatedAt };
  if (POLICIES.news({ auth, collection: 'news', kind: 'update', before: row.d, after })) return unavailable();
  return { after, compensatedAt, lineageKey, expiresAt: new Date(expiresAt).toISOString() };
}

/** Inspection is advisory; the writer must recheck after acquiring its own locks. */
export function inspectNewsDraftTitleUndo({ db, auth }: { db: NewsroomDatabase; auth: AuthContext }, input: CandidateInput) {
  const row = requireOwnIsolatedDraft(db, auth, input.newsId);
  const { after, expiresAt } = eligibleTitleCompensation(db, auth, input, row);
  return { newsId: input.newsId, sourceRevision: input.sourceRevision, expectedRevision: input.expectedRevision,
    previousTitle: after.title, currentTitle: row.d.title, expiresAt };
}

/** Called only by the authenticated business dispatcher, inside its writer transaction. */
export function undoNewsDraftTitle({ db, auth, ip }: { db: NewsroomDatabase; auth: AuthContext; ip?: string }, input: Input) {
  const { newsId, sourceRevision, expectedRevision, requestId } = input;
  const policy = undoPolicy(db);
  if (!policy.enabled) return unavailable();
  if ((policy.requiresScope && !input.scope) || (input.scope && (input.scope.userId !== auth.user.id || input.scope.dbId !== db.dbId)))
    return conflict();
  db.serializeEditLock(lockIdFor('news', newsId));
  const row = requireOwnIsolatedDraft(db, auth, newsId);

  // Request IDs are actor-bound; a caller cannot retrieve another editor's receipt.
  const key = 'news-draft-title-undo.v1.' + createHash('sha256').update(JSON.stringify([auth.user.id, requestId])).digest('hex');
  const saved = db.lockMeta(key, '');
  if (saved) {
    const receipt = JSON.parse(saved) as Receipt;
    if (receipt.newsId !== newsId || receipt.expectedRevision !== expectedRevision || receipt.sourceRevision !== sourceRevision) return conflict();
    return receipt;
  }
  const { after, compensatedAt, lineageKey } = eligibleTitleCompensation(db, auth, input, row);
  // Title-only compensation records a normal revision without entering publication, inbox or alert workflows.
  db.recordHistory('news', newsId, row.v, row.d, auth.user.id, auth.user.fullName);
  const result = db.writeRow('news', newsId, after, row.p, auth.user.id);
  const receipt: Receipt = { newsId, sourceRevision, expectedRevision, revision: result.v, compensatedAt };
  db.setMeta(key, JSON.stringify(receipt));
  db.setMeta(lineageKey, String(result.v));
  recordAuditEntry(db, auth.user, 'NEWS_DRAFT_TITLE_UNDONE', 'news', newsId, 'INFO',
    `تراجع تعويضي عن عنوان مسودة · النسخة السابقة، التعديل، التعويض: ${sourceRevision} → ${expectedRevision} → ${result.v}`, ip);
  return receipt;
}

export function newsDraftUndoRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.post('/:newsId/preview-draft-title-undo', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const newsId = String(req.params.newsId);
    if (!ENTITY_ID_PATTERN.test(newsId) || newsId === '.' || newsId === '..' || !undoPolicy(db).enabled) return unavailable();
    const binding = scope.safeParse(req.body?.scope);
    const candidate = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      if (!actor || !binding.success || binding.data.userId !== actor.user.id || binding.data.dbId !== db.dbId ||
          !undoPolicy(db).enabled) return unavailable();
      const row = requireOwnIsolatedDraft(db, actor, newsId);
      if (row.v < 2) return conflict();
      return inspectNewsDraftTitleUndo({ db, auth: actor }, { newsId, expectedRevision: row.v, sourceRevision: row.v - 1 });
    });
    res.json({ success: true, data: candidate });
  });
  router.post('/:newsId/undo-draft-title', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const policy = undoPolicy(db);
    if (!policy.enabled) return unavailable();
    const newsId = String(req.params.newsId);
    if (!ENTITY_ID_PATTERN.test(newsId) || newsId === '.' || newsId === '..') return unavailable();
    const parsed = request.safeParse(req.body);
    if (!parsed.success || (policy.requiresScope && !parsed.data.scope))
      throw new BusinessWriteError(400, 'حدد النسختين ومعرّف طلب صالحًا ومساحة العمل');
    if (parsed.data.scope && (parsed.data.scope.userId !== req.auth!.user.id || parsed.data.scope.dbId !== db.dbId)) return conflict();
    const data = await sync.runBusiness(req.auth!, { kind: 'undoNewsDraftTitle', input: { newsId, ...parsed.data } }, req.ip);
    if (!parsed.data.scope) return res.json({ success: true, data });
    const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
    if (!actor || parsed.data.scope.dbId !== db.dbId || parsed.data.scope.userId !== actor.user.id) return unavailable();
    const row = requireOwnIsolatedDraft(db, actor, newsId);
    res.json({ success: true, data, row });
  });
  return router;
}
