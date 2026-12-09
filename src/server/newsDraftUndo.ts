import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN, isLockActive, lockIdFor, type CollectionName } from '../shared/collections';
import type { AuthContext } from './auth';
import { requireAuth } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead, POLICIES } from './policy';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const windowMs = 10 * 60_000;
const request = z.strictObject({
  expectedRevision: z.number().int().min(2).max(Number.MAX_SAFE_INTEGER),
  sourceRevision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  requestId: z.uuid(),
});
type Input = z.infer<typeof request> & { newsId: string };
type CandidateInput = Omit<Input, 'requestId'>;
type Receipt = { newsId: string; sourceRevision: number; expectedRevision: number; revision: number; compensatedAt: string };
const enabled = () => process.env.MADAR_NEWS_DRAFT_UNDO === '1';
const unavailable = (): never => { throw new BusinessWriteError(404, 'التراجع عن عنوان هذه المسودة غير متاح'); };
const conflict = (): never => { throw new BusinessWriteError(409, 'لا يمكن التراجع عن هذا التعديل؛ راجع النسخة الحالية للمسودة', 'DRAFT_UNDO_CONFLICT'); };
const titleOnly = (before: Record<string, unknown>, after: Record<string, unknown>) => {
  const { title: a, updatedAt: _previousTime, ...previous } = before;
  const { title: b, updatedAt: _currentTime, ...current } = after;
  return typeof a === 'string' && a.trim().length > 0 && typeof b === 'string' && a !== b && isDeepStrictEqual(previous, current);
};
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
      version.version !== sourceRevision - index || !isolatedDraft(version.data)) ||
    !titleOnly(prior.data, row.d)) return conflict();
  const changedAt = Date.parse(prior.changedAt);
  if (!Number.isFinite(changedAt) || changedAt > now.getTime() || now.getTime() - changedAt > windowMs) return conflict();
  if (db.listCollection('bulletinStories').some(item => item.d.newsId === newsId) ||
    db.listCollection('episodes').some(item => Array.isArray(item.d.rundown) &&
      item.d.rundown.some((segment: { newsId?: string }) => segment?.newsId === newsId))) return conflict();

  const compensatedAt = now.toISOString();
  const after = { ...row.d, title: prior.data.title, updatedAt: compensatedAt };
  if (POLICIES.news({ auth, collection: 'news', kind: 'update', before: row.d, after })) return unavailable();
  return { after, compensatedAt, lineageKey };
}

/** Inspection is advisory; the writer must recheck after acquiring its own locks. */
export function inspectNewsDraftTitleUndo({ db, auth }: { db: NewsroomDatabase; auth: AuthContext }, input: CandidateInput) {
  const row = requireOwnIsolatedDraft(db, auth, input.newsId);
  const { after } = eligibleTitleCompensation(db, auth, input, row);
  return { newsId: input.newsId, sourceRevision: input.sourceRevision, expectedRevision: input.expectedRevision,
    previousTitle: after.title, currentTitle: row.d.title };
}

/** Called only by the authenticated business dispatcher, inside its writer transaction. */
export function undoNewsDraftTitle({ db, auth, ip }: { db: NewsroomDatabase; auth: AuthContext; ip?: string }, input: Input) {
  const { newsId, sourceRevision, expectedRevision, requestId } = input;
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

export function newsDraftUndoRouter(sync: SyncService): Router {
  const router = Router();
  router.post('/:newsId/undo-draft-title', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!enabled()) return unavailable();
    const newsId = String(req.params.newsId);
    if (!ENTITY_ID_PATTERN.test(newsId) || newsId === '.' || newsId === '..') return unavailable();
    const parsed = request.safeParse(req.body);
    if (!parsed.success) throw new BusinessWriteError(400, 'حدد النسختين ومعرّف طلب صالحًا');
    const data = await sync.runBusiness(req.auth!, { kind: 'undoNewsDraftTitle', input: { newsId, ...parsed.data } }, req.ip);
    res.json({ success: true, data });
  });
  return router;
}
