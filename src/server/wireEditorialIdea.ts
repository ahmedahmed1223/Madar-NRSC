import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import { newId } from '../shared/ids';
import { makeNewsSlug } from '../shared/newsWorkflow';
import { stationsOf } from '../shared/stations';
import type { WireIdeaReceipt, WireIdeaReview, WireIdeaScope } from '../shared/wireEditorialIdea';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageRecordAccess } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { moduleAllowed } from './moduleAccess';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';

const recordId = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const request = z.object({
  scope: z.object({ userId: recordId, dbId: z.string().min(1).max(128), stationId: recordId.nullable() }).strict(),
  sourceVersion: z.number().int().positive(),
}).strict();
type AcceptIdea = Pick<WireIdeaReview, 'scope' | 'sourceVersion'> & { wireId: string };
type Access = ReturnType<typeof coverageRecordAccess>;

const reason = 'مادة مسجّلة تصلح نقطة بداية لمتابعة التطورات بعد الرصد.';
const question = 'ما الذي تغيّر بعد رصد المادة، وما المصدر المستقل الذي يؤكده؟';

function unavailable(): never {
  throw new BusinessWriteError(404, 'مادة المصدر غير متاحة.');
}

function stale(message = 'تغيّرت المادة أو سياق العمل. أعد مراجعة الفكرة.'): never {
  throw new BusinessWriteError(409, message, 'WIRE_IDEA_STALE');
}

function scopeOf(db: NewsroomDatabase, auth: AuthContext): WireIdeaScope {
  return { userId: auth.user.id, dbId: db.dbId, stationId: auth.user.stationId || null };
}

function sameScope(a: WireIdeaScope, b: WireIdeaScope) {
  return a.userId === b.userId && a.dbId === b.dbId && a.stationId === b.stationId;
}

function mayCreate(auth: AuthContext, access: Access, scope: WireIdeaScope) {
  return auth.can('news.create') && moduleAllowed(auth, 'news', scope.stationId ?? undefined) &&
    (scope.stationId === null || stationsOf(access.settings).some(station => station.id === scope.stationId));
}

function ideaSource(db: NewsroomDatabase, access: Access, wireId: string) {
  const row = db.getRow('wires', wireId);
  if (!access.canRead('wires', row)) return unavailable();
  const title = text(row.d?.title, 300);
  const name = text(row.d?.sourceName, 160);
  if (!title || !name) return unavailable();
  return { row, source: { id: row.id, path: '/wires/' + encodeURIComponent(row.id), title, name } };
}

const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : '';
const ideaTitle = (sourceTitle: string) => 'متابعة: ' + sourceTitle.slice(0, 172);

function receiptKey(scope: WireIdeaScope, wireId: string) {
  return 'wire-idea-follow-up:v1:' + createHash('sha256').update(JSON.stringify([scope.userId, scope.stationId, wireId])).digest('hex');
}

function confirmedReceipt(db: NewsroomDatabase, access: Access, scope: WireIdeaScope, raw: string): WireIdeaReceipt {
  const receipt = JSON.parse(raw) as WireIdeaReceipt;
  const draft = db.getRow('news', receipt.draftId);
  if (!access.canRead('news', draft) || draft.d?.authorId !== scope.userId ||
    (draft.d?.stationId || null) !== scope.stationId || draft.d?.wireId !== receipt.wireId) {
    return stale('حُفظت مسودة لهذه الفكرة سابقًا ولم تعد متاحة.');
  }
  return receipt;
}

function reviewIdea(db: NewsroomDatabase, auth: AuthContext, wireId: string): WireIdeaReview {
  if (!auth.can('news.view')) return unavailable();
  const access = coverageRecordAccess(db, auth);
  const scope = scopeOf(db, auth);
  const { row, source } = ideaSource(db, access, wireId);
  const raw = db.getMeta(receiptKey(scope, wireId));
  const receipt = raw ? confirmedReceipt(db, access, scope, raw) : undefined;
  return { kind: 'follow-up', scope, sourceVersion: row.v, canAccept: mayCreate(auth, access, scope),
    source, title: ideaTitle(source.title), reason, question, receipt };
}

function creationFields(scope: WireIdeaScope, auth: AuthContext, row: EntityRow, source: WireIdeaReview['source'], id: string, now: string) {
  const title = ideaTitle(source.title);
  return {
    id, title, shortTitle: title.slice(0, 90), slug: makeNewsSlug(title, id), status: 'DRAFT',
    stationId: scope.stationId ?? undefined, wireId: row.id,
    sourceId: row.d.sourceId === 'manual' ? '' : text(row.d.sourceId, 128), sourceName: source.name,
    categoryId: '', authorId: auth.user.id, authorName: auth.user.fullName, priority: 'NORMAL',
    content: '', summary: '', eventDate: '', mainImageUrl: '', keywords: [], locationName: '', isBreaking: false,
    internalNotes: ['سؤال المتابعة: ' + question, 'المصدر المسجّل: ' + source.name, 'مادة المصدر: ' + source.path].join('\n'),
    workflowLogs: [{ id: newId('log'), newsId: id, action: 'CREATED', toStatus: 'DRAFT', timestamp: now,
      changedBy: { id: auth.user.id, name: auth.user.fullName, role: auth.user.role }, comment: 'إنشاء مسودة من فكرة متابعة' }],
    viewsCount: 0, createdAt: now, updatedAt: now,
  };
}

/** Saves the draft and its retry receipt in the same writer transaction. */
export function acceptWireEditorialIdea({ db, sync, auth, ip }: {
  db: NewsroomDatabase; sync: SyncService; auth: AuthContext; ip?: string;
}, input: AcceptIdea): WireIdeaReceipt {
  const scope = scopeOf(db, auth);
  if (!sameScope(scope, input.scope)) return stale();
  if (!auth.can('news.view')) return unavailable();
  const access = coverageRecordAccess(db, auth);
  if (!mayCreate(auth, access, scope)) throw new BusinessWriteError(403, 'لا تملك صلاحية إنشاء مسودة خبر في هذه المحطة.');
  ideaSource(db, access, input.wireId);
  const key = receiptKey(scope, input.wireId);
  const raw = db.lockMeta(key, '');
  const { row, source } = ideaSource(db, access, input.wireId);
  if (raw) {
    const receipt = confirmedReceipt(db, access, scope, raw);
    if (receipt.sourceVersion !== input.sourceVersion) return stale('حُفظت مسودة من مراجعة سابقة. أعد فتح الفكرة.');
    return receipt;
  }
  if (row.v !== input.sourceVersion) return stale();

  const draftId = newId('nws');
  const createdAt = new Date().toISOString();
  const result = sync.apply(auth, [{ c: 'news', id: draftId, op: 'upsert',
    d: creationFields(scope, auth, row, source, draftId, createdAt) }], ip, false)[0];
  if (result.ok === false) throw new BusinessWriteError(result.code === 'FORBIDDEN' ? 403 : 409, result.message);
  const receipt: WireIdeaReceipt = { ideaKind: 'follow-up', wireId: row.id, sourceVersion: row.v, draftId,
    path: '/news/' + encodeURIComponent(draftId), createdAt };
  db.setMeta(key, JSON.stringify(receipt));
  return receipt;
}

export function wireEditorialIdeaRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get('/:wireId/editorial-idea', requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const wireId = recordId.safeParse(req.params.wireId);
    if (!wireId.success) return unavailable();
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      return actor ? reviewIdea(db, actor, wireId.data) : unavailable();
    });
    res.json({ data });
  });
  router.post('/:wireId/editorial-idea', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const wireId = recordId.safeParse(req.params.wireId);
    const parsed = request.safeParse(req.body);
    if (!wireId.success || !parsed.success) throw new BusinessWriteError(400, 'طلب اعتماد الفكرة غير صالح.');
    const { scope, sourceVersion } = parsed.data;
    const input: AcceptIdea = { wireId: wireId.data, sourceVersion, scope: { ...scope, stationId: scope.stationId ?? null } };
    const data = await sync.runBusiness(req.auth!, { kind: 'acceptWireEditorialIdea', input }, req.ip);
    res.json({ data });
  });
  return router;
}
