import { ideaDue } from '../shared/editorialIdeaBank';
import { knowledgeSchema, knowledgeLinksSchema, canInsertKnowledge, type KnowledgeLink } from '../shared/editorialKnowledge';
import { SyncReject } from './syncStampers';
import type { Episode } from '../types';
import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { ENTITY_ID_PATTERN, type EntityRow } from '../shared/collections';
import { departmentsAtStation, departmentsOf, findDepartmentId } from '../shared/departments';
import { IDEA_BANK_DOMAINS, IDEA_BANK_ENTRY_LIMIT, type EditorialIdea, type IdeaBankDomain, type IdeaBankScope, type IdeaStatus, type IdeaText, type IdeaVisibility, type ProgrammeIdeaTarget } from '../shared/editorialIdeaBank';
import { findUserRole } from '../shared/rbac';
import { canOpenScreen } from '../shared/screens';
import { stationsOf } from '../shared/stations';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { coverageRecordAccess } from './coverageAccess';
import type { NewsroomDatabase } from './db';
import { createEditorialNewsDraft } from './editorialNewsDraft';
import { moduleAllowed } from './moduleAccess';
import { stationBindingVisible } from './policy';
import { createProgrammeIdeaDraft } from './programmeIdeaDraft';
import { BusinessWriteError } from './postgres/businessCommands';
import type { SyncService } from './sync';
import { acceptWireEditorialIdea } from './wireEditorialIdea';

const domain = z.enum(IDEA_BANK_DOMAINS);
const id = z.string().regex(ENTITY_ID_PATTERN).refine(value => value !== '.' && value !== '..');
const ideaId = z.string().regex(/^idea-[0-9a-f]{64}$/);
const version = z.number().int().positive();
const visibility = z.enum(['private', 'team']);
const plain = (max: number) => z.string().trim().min(3).max(max)
  .refine(value => !/[<>\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/u.test(value));
const textShape = { title: plain(180).refine(value => !/[\r\n\t]/.test(value)), angle: plain(420), reason: plain(500), knowledge: knowledgeSchema.optional() };
const scopeShape = z.object({ userId: id, dbId: z.string().min(1).max(128), stationId: id.nullable(), departmentId: id.nullable() }).strict();
const target = { scope: scopeShape, ideaId, version };
const programmeSelection = z.object({ programId: id, programVersion: version, seasonNumber: version, episodeNumber: version }).strict();
const command = z.discriminatedUnion('action', [
  z.object({ action: z.literal('create'), scope: scopeShape, requestId: z.uuid(), ...textShape,
    source: z.object({ wireId: id, version }).strict().optional(),
  }).strict(),
  z.object({ action: z.literal('edit'), ...target, ...textShape, sourceVersion: version.optional() }).strict(),
  z.object({ action: z.literal('visibility'), ...target, visibility }).strict(),
  z.object({ action: z.literal('decide'), ...target, decision: z.enum(['accept', 'reject', 'defer']) }).strict(),
  z.object({ action: z.literal('convert'), ...target, confirmed: z.literal(true).optional(), programme: programmeSelection.optional() }).strict(),
]);
type Input = z.infer<typeof command> & { domain: IdeaBankDomain };

const rules = {
  news: { module: 'editorialAi', screen: 'news-preparation', edit: ['news.create', 'news.edit_any', 'news.edit_own'],
    review: ['news.review', 'news.approve', 'news.edit_any'] },
  programmes: { module: 'programmeAi', screen: 'programmes-preparation',
    edit: ['episodes.create', 'episodes.edit'], review: ['episodes.edit', 'programs.manage'] },
} as const;

type Team = { stationId: string; departmentId: string };
type StoredIdea = IdeaText & {
  domain: IdeaBankDomain; ownerId: string; stationId: string | null; departmentId: string | null;
  createDigest: string; status: IdeaStatus; visibility: IdeaVisibility; createdAt: string; updatedAt: string;
  wire?: { wireId: string; version: number }; decision?: { by: string; at: string; sourceVersion?: number };
  conversion?: { expectedVersion: number; receipt: { draftId: string; createdAt: string; programme?: ProgrammeIdeaTarget } };
};
type IdeaRow = EntityRow & { d: StoredIdea };
type Writer = { db: NewsroomDatabase; sync: SyncService; auth: AuthContext; ip?: string };

function unavailable(): never {
  throw new BusinessWriteError(404, 'بنك الأفكار أو الفكرة غير متاحين.');
}
function conflict(message = 'تغيّرت الفكرة أو مساحة العمل. أعد قراءة النسخة الحالية.'): never {
  throw new BusinessWriteError(409, message, 'IDEA_BANK_CONFLICT');
}
function denied(): never {
  throw new BusinessWriteError(403, 'لا تسمح صلاحيتك بهذا الإجراء في بنك الأفكار.');
}

function accessFor(db: NewsroomDatabase, auth: AuthContext, workspace: IdeaBankDomain) {
  const records = coverageRecordAccess(db, auth);
  const departments = departmentsOf(records.settings);
  const stationId = auth.user.stationId || null;
  const departmentId = findDepartmentId(auth.user, departments) ?? null;
  const rule = rules[workspace];
  const role = findUserRole(auth.user, auth.roles);
  if (!moduleAllowed(auth, rule.module, stationId ?? undefined) ||
      !canOpenScreen(rule.screen, role, auth.can, auth.user.role === 'SUPER_ADMIN')) return unavailable();
  const scope: IdeaBankScope = { dbId: db.dbId, userId: auth.user.id, stationId, departmentId };
  const team = stationId && departmentId &&
    departmentsAtStation(stationId, departments).some(department => department.id === departmentId) &&
    stationsOf(records.settings).some(station => station.id === stationId)
    ? { stationId, departmentId } : undefined;
  return { records, scope, team, domain: workspace, canCreate: rule.edit.some(permission => auth.can(permission)),
    canReview: rule.review.some(permission => auth.can(permission)),
    stationVisible: (ownerStation: string | null) => stationBindingVisible(auth, ownerStation, records.settings) &&
      moduleAllowed(auth, rule.module, ownerStation ?? undefined) };
}
type Access = ReturnType<typeof accessFor>;

function matchesTeam(idea: StoredIdea, team?: Team): boolean {
  return !!team && idea.stationId === team.stationId && idea.departmentId === team.departmentId;
}

function wireReference(db: NewsroomDatabase, access: Access, wireId: string) {
  const row = db.getRow('wires', wireId);
  if (!access.records.canRead('wires', row)) return;
  const title = typeof row.d.title === 'string' ? row.d.title.trim().slice(0, 300) : '';
  const name = typeof row.d.sourceName === 'string' ? row.d.sourceName.trim().slice(0, 160) : '';
  if (title && name) return { wireId: row.id, path: '/wires/' + encodeURIComponent(row.id), title, name, version: row.v };
}

function visibleIdea(db: NewsroomDatabase, access: Access, row: EntityRow | null) {
  if (!row || row.deleted || row.d?.domain !== access.domain) return;
  const idea = row as IdeaRow;
  const owned = idea.d.ownerId === access.scope.userId;
  const isTeam = matchesTeam(idea.d, access.team);
  if (!access.stationVisible(idea.d.stationId) || (!owned && (idea.d.visibility !== 'team' || !isTeam))) return;
  const wire = idea.d.wire;
  const source = wire && wireReference(db, access, wire.wireId);
  // The proposal text may depend on a now-inaccessible source.
  if (wire && !source) return;
  return { row: idea, owned, isTeam, source: source && wire ? { ...source, reviewedVersion: wire.version } : undefined };
}
type Visible = NonNullable<ReturnType<typeof visibleIdea>>;

function scopedProgramme(db: NewsroomDatabase, access: Access, programId: string, station: string | null) {
  const row = db.getRow('programs', programId);
  return access.records.canRead('programs', row) && (!row.d.stationId || row.d.stationId === station) ? row : undefined;
}

function validDraft(db: NewsroomDatabase, access: Access, { d }: IdeaRow) {
  const receipt = d.conversion?.receipt;
  if (!receipt) return;
  if (d.domain === 'programmes') {
    const target = receipt.programme;
    const row = db.getRow('episodes', receipt.draftId);
    if (target && access.records.canRead('episodes', row) && row.d.programId === target.programId &&
        (row.d.stationId || null) === d.stationId && scopedProgramme(db, access, target.programId, d.stationId)) {
      return { id: row.id, path: '/episodes/' + encodeURIComponent(row.id) };
    }
    return;
  }
  const row = db.getRow('news', receipt.draftId);
  if (access.records.canRead('news', row) && row.d.authorId === d.ownerId && (!d.wire || row.d.wireId === d.wire.wireId) &&
      (row.d.stationId || null) === d.stationId) return { id: row.id, path: '/news/' + encodeURIComponent(row.id) };
}

const canDecide = (access: Access, view: Visible) => !view.row.d.conversion &&
  (view.owned ? access.canCreate : access.canReview && view.isTeam);

const mayCreateDraft = (auth: AuthContext, workspace: IdeaBankDomain) => workspace === 'news' ? auth.can('news.create')
  : auth.can('episodes.create') && (auth.can('programs.view') || auth.can('programs.manage'));

function sameProgramme(a?: ProgrammeIdeaTarget, b?: ProgrammeIdeaTarget) {
  return !a && !b || !!a && !!b && a.programId === b.programId && a.programVersion === b.programVersion &&
    a.seasonNumber === b.seasonNumber && a.episodeNumber === b.episodeNumber;
}

function present(db: NewsroomDatabase, auth: AuthContext, access: Access, view: Visible): EditorialIdea {
  const { d, id, v } = view.row;
  const team = d.visibility === 'team' && d.stationId && d.departmentId ?
    { stationId: d.stationId, departmentId: d.departmentId } : undefined;
  const draft = view.owned ? validDraft(db, access, view.row) : undefined;
  return { id, version: v, domain: d.domain, ownerId: d.ownerId, title: d.title, angle: d.angle, reason: d.reason, knowledge: d.knowledge,
    status: d.status === 'deferred' && (ideaDue(d.decision?.at) || (view.source && view.source.version !== (d.decision?.sourceVersion ?? view.source.reviewedVersion))) ? 'candidate' : d.status,
    visibility: d.visibility, team, createdAt: d.createdAt, updatedAt: d.updatedAt, decision: d.decision,
    source: view.source, converted: !!d.conversion, draft, canEdit: view.owned && access.canCreate && !d.conversion,
    canShare: view.owned && access.canCreate && view.isTeam,
    canUnshare: view.owned && access.canCreate && d.visibility === 'team',
    canDecide: canDecide(access, view),
    canConvert: view.owned && mayCreateDraft(auth, d.domain) && d.stationId === access.scope.stationId &&
      d.status === 'accepted' && !d.conversion && (!d.wire || view.source?.version === d.wire.version) };
}

const contextMatches = (a: IdeaBankScope, b: z.infer<typeof scopeShape>) => a.dbId === b.dbId && a.userId === b.userId &&
  a.stationId === b.stationId && a.departmentId === b.departmentId;
const digest = (fields: unknown) => createHash('sha256').update(JSON.stringify(fields)).digest('hex');
const textOf = ({ title, angle, reason, knowledge }: IdeaText): IdeaText => ({ title, angle, reason, knowledge });

function createIdea({ db, auth }: Writer, access: Access, input: Extract<Input, { action: 'create' }>) {
  if (!access.canCreate) return denied();
  if (input.source && input.domain !== 'news') throw new BusinessWriteError(400, 'مادة الوكالة متاحة في بنك أفكار الأخبار.');
  const recordId = 'idea-' + digest([auth.user.id, input.domain, input.requestId.toLowerCase()]);
  db.serializeEditLock('idea-bank-row:' + recordId);
  const createDigest = digest([access.scope.stationId, access.scope.departmentId, textOf(input), input.source]);
  const previous = db.getRow('editorialIdeas', recordId, true);
  if (previous) {
    const visible = visibleIdea(db, access, previous);
    if (!visible || visible.row.d.createDigest !== createDigest) return conflict();
    return present(db, auth, access, visible);
  }
  const wire = input.source;
  if (wire && wireReference(db, access, wire.wireId)?.version !== wire.version) return conflict('تغيّرت مادة المصدر. أعد مراجعتها.');
  const now = new Date().toISOString();
  const value: StoredIdea = { ...textOf(input), domain: input.domain, ownerId: auth.user.id,
    stationId: access.scope.stationId, departmentId: access.scope.departmentId, status: 'candidate',
    visibility: 'private', createDigest, wire, createdAt: now, updatedAt: now };
  const saved = db.writeRow('editorialIdeas', recordId, value, db.positionBounds('editorialIdeas').min - 1, auth.user.id);
  const view = visibleIdea(db, access, saved);
  if (!view) return unavailable();
  return present(db, auth, access, view);
}

const decisions = { accept: 'accepted', reject: 'rejected', defer: 'deferred' } as const;

/** Called by the business dispatcher on the writer, with version and visibility rechecked. */
export function changeEditorialIdeaBank(context: Writer, input: Input): { idea: EditorialIdea } {
  const { db, auth } = context;
  const access = accessFor(db, auth, input.domain);
  if (!contextMatches(access.scope, input.scope)) return conflict();
  if (input.action === 'create') return { idea: createIdea(context, access, input) };

  db.serializeEditLock('idea-bank-row:' + input.ideaId);
  const view = visibleIdea(db, access, db.getRow('editorialIdeas', input.ideaId));
  if (!view) return unavailable();
  const { row, owned, isTeam, source } = view;
  const idea = row.d;
  const now = new Date().toISOString();
  let patch: Partial<StoredIdea>;
  if (input.action === 'convert') {
    if (!owned) return denied();
    if (idea.status !== 'accepted') return conflict('اعتمد الفكرة قبل تحويلها إلى مسودة.');
    if (!mayCreateDraft(auth, idea.domain) || idea.stationId !== access.scope.stationId) return denied();
    if (idea.domain === 'programmes' && !input.programme) return conflict('حدّد البرنامج والموسم ورقم الحلقة.');
    if (idea.domain === 'news' && input.programme) throw new BusinessWriteError(400, 'اختيار البرنامج مخصص لأفكار البرامج.');
    if (!idea.wire && input.confirmed !== true) {
      throw new BusinessWriteError(400, 'أكّد إنشاء المسودة.', 'IDEA_CONVERSION_CONFIRMATION_REQUIRED');
    }
    if (idea.conversion) {
      if (!sameProgramme(input.programme, idea.conversion.receipt.programme) || !validDraft(db, access, row) ||
          (input.version !== row.v && input.version !== idea.conversion.expectedVersion)) return conflict();
      return { idea: present(db, auth, access, view) };
    }
    if (row.v !== input.version || (idea.wire && source?.version !== idea.wire.version)) {
      return conflict('تغيّرت الفكرة أو مادة المصدر. أعد مراجعتها.');
    }
    const { userId, stationId, dbId } = access.scope;
    let receipt: NonNullable<StoredIdea['conversion']>['receipt'];
    if (input.programme) {
      const program = scopedProgramme(db, access, input.programme.programId, stationId);
      if (!program) return unavailable();
      if (program.v !== input.programme.programVersion || program.d.status === 'ARCHIVED') {
        return conflict('تغيّر البرنامج المختار. أعد اختياره من قائمة البرامج المتاحة.');
      }
      receipt = createProgrammeIdeaDraft(context, { stationId, idea: textOf(idea), programme: input.programme, program: program.d });
    } else if (idea.wire) {
      receipt = acceptWireEditorialIdea(context, { scope: { userId, stationId, dbId }, wireId: idea.wire.wireId,
        sourceVersion: idea.wire.version }, textOf(idea));
    } else {
      receipt = createEditorialNewsDraft(context, { title: idea.title, stationId,
        notes: ['زاوية الفكرة: ' + idea.angle, 'سبب المتابعة: ' + idea.reason], workflowComment: 'إنشاء مسودة من بنك الأفكار' });
    }
    patch = { conversion: { expectedVersion: row.v, receipt } };
  } else {
    if (row.v !== input.version) return conflict();
    if (input.action === 'visibility') {
      if (!owned || !access.canCreate || (input.visibility === 'team' && !isTeam)) return denied();
      if (idea.visibility === input.visibility) return { idea: present(db, auth, access, view) };
      patch = { visibility: input.visibility };
    } else if (input.action === 'edit') {
      if (!owned || !access.canCreate || idea.conversion) return denied();
      if (idea.knowledge && !input.knowledge) return conflict('القالب المعرفي مطلوب. حدّث المحرر قبل التعديل.');
      if (input.sourceVersion !== undefined && source?.version !== input.sourceVersion) return conflict('تغيّرت مادة المصدر.');
      const text = textOf(input);
      const wire = idea.wire && { ...idea.wire, version: input.sourceVersion ?? idea.wire.version };
      if (JSON.stringify(textOf(idea)) === JSON.stringify(text) && idea.wire?.version === wire?.version) {
        return { idea: present(db, auth, access, view) };
      }
      patch = { ...text, wire, status: 'candidate', decision: undefined };
    } else {
      if (!canDecide(access, view)) return denied();
      const status = decisions[input.decision];
      if (status === present(db, auth, access, view).status) return { idea: present(db, auth, access, view) };
      patch = { status, decision: { by: auth.user.id, at: now, ...(status === 'deferred' && view.source && { sourceVersion: view.source.version }) } };
    }
  }
  const saved = db.writeRow('editorialIdeas', row.id, { ...idea, ...patch, updatedAt: now }, row.p, auth.user.id);
  const result = visibleIdea(db, access, saved);
  if (!result) return unavailable();
  return { idea: present(db, auth, access, result) };
}

function viewBank(db: NewsroomDatabase, auth: AuthContext, workspace: IdeaBankDomain, target?: string) {
  const access = accessFor(db, auth, workspace);
  if (target) {
    const found = visibleIdea(db, access, db.getRow('editorialIdeas', target));
    if (!found) return unavailable();
    return { scope: access.scope, idea: present(db, auth, access, found) };
  }
  const owner = db.listEditorialIdeaRows(workspace, auth.user.id, IDEA_BANK_ENTRY_LIMIT);
  const shared = access.team ? db.listEditorialIdeaRows(workspace, auth.user.id, IDEA_BANK_ENTRY_LIMIT, access.team) : [];
  const ideas = [...owner, ...shared].flatMap(row => {
    const found = visibleIdea(db, access, row);
    return found ? [present(db, auth, access, found)] : [];
  });
  return { scope: access.scope, canCreate: access.canCreate, ideas };
}

/** Only opaque ids travel with the shared script. Dereference anew under the reader's own access. */
type KnowledgeTarget = { id: string; status: string; stationId?: string; ownerStationId?: string };
export function checkKnowledgeLinks(db: NewsroomDatabase, auth: AuthContext, prior: KnowledgeLink[] | undefined,
  next: unknown, target: KnowledgeTarget | undefined, editable: boolean) {
  if (next === undefined) return;
  const parsed = knowledgeLinksSchema.safeParse(next);
  if (!parsed.success) throw new SyncReject('INVALID', 'راجع مراجع القوالب المعرفية للفقرة أو القصة');
  for (const ref of parsed.data) {
    if (Array.isArray(prior) && prior.some(old => old.id === ref.id && old.version === ref.version && old.domain === ref.domain)) continue;
    const error = new SyncReject('FORBIDDEN', 'القالب غير متاح أو تغيّرت نسخته. راجع المصدر قبل الإدراج.');
    if (!target || !editable || db.getRow('onAir', target.id)?.d.status === 'LIVE') {
      throw new SyncReject('INVALID', 'يمكن إدراج قالب معرفي أثناء الإعداد فقط.');
    }
    try {
      const result = viewBank(db, auth, ref.domain, ref.id);
      if (!('idea' in result) || !result.idea || result.idea.version !== ref.version || !canInsertKnowledge(result.idea) ||
        [target.stationId, target.ownerStationId].some(id => id && id !== result.scope.stationId)) throw error;
    } catch (e) {
      if (e instanceof BusinessWriteError) throw error;
      throw e;
    }
  }
}

const editableEpisodeStates = new Set(['PLANNING', 'IN_PREPARATION', 'PREPARING', 'READY', 'RECORDING', 'RECORDED', 'EDITING']);
export function checkEpisodeKnowledgeLinks(db: NewsroomDatabase, auth: AuthContext, before: Episode | null, after: Episode) {
  const editable = editableEpisodeStates.has(after.status) && (!before || editableEpisodeStates.has(before.status));
  for (const key of ['rundown', 'rundownSegments'] as const) {
    const segments = after[key];
    if (!Array.isArray(segments) || !segments.some(row => row?.knowledgeRefs !== undefined)) continue;
    const previous = before?.[key];
    const prior = new Map(Array.isArray(previous) ? previous.map(row => [row.id, row.knowledgeRefs]) : []);
    for (const row of segments) {
      checkKnowledgeLinks(db, auth, prior.get(row?.id), row?.knowledgeRefs, after, editable);
      prior.delete(row?.id);
    }
  }
}

export function editorialIdeaBankRouter(db: NewsroomDatabase, sync: SyncService): Router {
  const router = Router();
  router.get(['/:domain', '/:domain/:ideaId'], requireAuth, (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const workspace = domain.safeParse(req.params.domain);
    const target = ideaId.optional().safeParse(req.params.ideaId);
    if (!workspace.success || !target.success) return unavailable();
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      return actor ? viewBank(db, actor, workspace.data, target.data) : unavailable();
    });
    res.json({ data });
  });
  router.post('/:domain', requireAuth, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const workspace = domain.safeParse(req.params.domain);
    const request = command.safeParse(req.body);
    if (!workspace.success) return unavailable();
    if (!request.success) throw new BusinessWriteError(400, 'تحقق من عنوان الفكرة وزاويتها وسببها ونسخة الطلب.');
    const data = await sync.runBusiness(req.auth!, { kind: 'changeEditorialIdeaBank', input: { ...request.data, domain: workspace.data } }, req.ip);
    res.json({ data });
  });
  return router;
}
