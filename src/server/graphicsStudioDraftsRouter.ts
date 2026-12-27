import { graphicsWorkerBuild, graphicsWorkerQueue, graphicsWorkerStatus } from './graphicsWorkerQueue';
import { graphicsStudioPolicy, isGraphicsSystemAdmin } from './graphicsStudioSettings';
import { recordAuditEntry } from './businessAudit';
import { readApprovedGrafPoster } from './graphicsApprovedPoster';
import { createHash, randomUUID } from 'node:crypto';
import { raw, Router, type Request } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { ografEditorialFieldsSchema } from '../shared/ografEditorialFields';
import { graphicDefaultsSchema, type GraphicDefaults } from '../shared/ografDefaults';
import { canRead } from './policy';
import { studioMediaUpload } from './linkedMedia';
import { mediaRightsIssue } from '../shared/mediaEditorial';
import type { ApprovedOgrafReference } from '../shared/ografStory';
import type { User } from '../types';
import { currentBusinessActor, requireAuth, requirePermission, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { graphicsCandidateMetaPrefix, discardUncommittedGraphicsArtifact, readGraphicsCertificationArtifact, storeGraphicsCertificationArtifact } from './graphicsCertificationArtifacts';
import { certifyFrozenGraphicsCandidate } from './graphicsCertificationTransfer';
import { certifyNativeTemplate, nativeFields, nativeFormat, nativeTemplate } from './graphicsBuiltinCertification';
import { moduleAllowed, requireModule } from './moduleAccess';
import { graphicsPage, graphicsUsage, libraryQuery, managementInput } from './graphicsStudioLibrary';
import { draftScope, ownerKey, ownsDraft, parseDrafts, readDraftFile, storeDraft, summary, withSource, type Draft } from './graphicsStudioStorage';
import { inspectProjectFile, maxProjectFile, quickSourceLimit, studioProject } from './graphicsStudioProjectFile';

const maxDrafts = 512;
const saveInput = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  source: z.string().min(1).max(quickSourceLimit),
});
const projectQuery = z.strictObject({ revision: z.string().regex(/^(0|[1-9][0-9]{0,15})$/).transform(Number)
  .pipe(z.int().nonnegative().max(Number.MAX_SAFE_INTEGER - 1)) });
type Candidate = {
  id: string; draftId: string; revision: number;
  state: 'pending_certification' | 'certifying' | 'verified_evidence' | 'certification_failed' | 'approved' | 'changes_requested';
  changeRequest?: string;
  scope?: { stationId: string; departmentId: string };
  sourceScope?: { stationId: string; departmentId: string };
  review?: { by: string; name: string; at: string; selfApproved?: true };
  lease?: { id: string; expiresAt: number };
  artifactRef?: string;
  evidence?: Awaited<ReturnType<typeof certifyFrozenGraphicsCandidate>>['evidence'];
  name: string; submittedAt: string; sha256: string; source?: string; category?: string;
};
const candidateKey = (ownerId: string) => graphicsCandidateMetaPrefix + ownerId;
const candidateInput = z.strictObject({ revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
const parseCandidates = (stored: string | null): Candidate[] => stored === null ? [] : JSON.parse(stored);
const candidateSummary = ({ source: _source, sourceScope: _sourceScope, lease: _lease, evidence: _evidence, artifactRef: _artifactRef, scope: _scope, review: _review, ...metadata }: Candidate) => metadata;
type GraphicsScope = NonNullable<Candidate['scope']>;
type GraphicsReviewQueueItem = { id: string; ownerId: string; revision: number; name: string; submittedAt: string };
const reviewQueueKey = (scope: GraphicsScope) =>
  'graphicsStudio.review.scope:' + JSON.stringify([scope.stationId, scope.departmentId]);
const parseReviewQueue = (value: string | null): GraphicsReviewQueueItem[] =>
  value === null ? [] : JSON.parse(value);
const maxReviewQueue = 1024;
const leaseMs = 150_000;

// Only an administrator-supplied isolated runner handles executable OGraf.
export async function runPendingGraphicsCertification(
  db: NewsroomDatabase, owner: string, id: string, pinnedBuild: string,
  runIsolated: Parameters<typeof certifyFrozenGraphicsCandidate>[3],
) {
  return processFrozenRevision(db, owner, id, (item, lease) =>
    certifyFrozenGraphicsCandidate(item, lease, pinnedBuild, runIsolated));
}

// Both workflows share the same lease, storage, recovery and approval queue.
// An HTTP caller cannot supply a result or elevate technical evidence to approval.
async function processFrozenRevision(
  db: NewsroomDatabase, owner: string, id: string,
  certify: (item: Candidate & { source: string }, lease: string) => Promise<{ packageBytes: Uint8Array; evidence: NonNullable<Candidate['evidence']> }>,
) {
  const key = candidateKey(owner);
  const claimed = db.transaction(() => {
    const entries = parseCandidates(db.lockMeta(key));
    const now = Date.now();
    const index = entries.findIndex(item => item.id === id && (item.state === 'pending_certification' ||
      (item.state === 'certifying' && item.lease !== undefined && item.lease.expiresAt <= now)));
    if (index < 0) return null;
    const lease = { id: randomUUID(), expiresAt: now + leaseMs };
    const item: Candidate = { ...entries[index], state: 'certifying', lease };
    entries[index] = item;
    db.setMeta(key, JSON.stringify(entries));
    return { item: withSource(db, owner, item), lease, id };
  });
  if (!claimed) return { status: 'not_claimed' } as const;

  const { item, lease } = claimed;
  let evidence: Candidate['evidence'];
  try {
    if (!item) throw new Error('Missing graphics source');
    const verified = await certify(item, lease.id);
    await storeGraphicsCertificationArtifact(db.dataDir, lease.id, verified.packageBytes);
    evidence = verified.evidence;
  } catch {
    // Do not return or persist upstream diagnostics; they may include user input.
    evidence = undefined;
  }
  const outcome = db.transaction(() => {
    const entries = parseCandidates(db.lockMeta(key));
    const index = entries.findIndex(candidate => candidate.id === claimed.id &&
      candidate.state === 'certifying' && candidate.lease?.id === lease.id &&
      candidate.lease.expiresAt > Date.now());
    if (index < 0) return { status: 'lease_lost' } as const;
    const { lease: _lease, ...stored } = entries[index];
    let acceptedEvidence = evidence;
    if (evidence && stored.scope) {
      const keyForReview = reviewQueueKey(stored.scope);
      const pending = parseReviewQueue(db.lockMeta(keyForReview, '[]'));
      if (pending.length >= maxReviewQueue) acceptedEvidence = undefined;
      else db.setMeta(keyForReview, JSON.stringify([{
        id: stored.id, ownerId: owner, revision: stored.revision, name: stored.name, submittedAt: stored.submittedAt,
      }, ...pending]));
    }
    const state = acceptedEvidence ? 'verified_evidence' : 'certification_failed';
    entries[index] = { ...stored, state, evidence: acceptedEvidence, artifactRef: acceptedEvidence ? lease.id : undefined };
    db.setMeta(key, JSON.stringify(entries));
    return { status: state };
  });
  if (outcome.status !== 'verified_evidence' && evidence) {
    await discardUncommittedGraphicsArtifact(db.dataDir, lease.id);
  }
  return outcome;
}

export async function readVerifiedGraphicsArtifact(db: NewsroomDatabase, owner: string, id: string) {
  const verified = withSource(db, owner, parseCandidates(db.getMeta(candidateKey(owner))).find(item =>
    item.id === id && item.state === 'verified_evidence'));
  if (!verified || !hasVerifiedPackage(verified)) return null;
  const { packageSize, packageSha256 } = verified.evidence;
  return {
    evidence: verified.evidence,
    bytes: await readGraphicsCertificationArtifact(db.dataDir, verified.artifactRef, packageSize, packageSha256),
  };
}


const missing = 'مسودة الجرافيك غير موجودة.';

function readProject(source: string, upstreamPilot: boolean) {
  if (Buffer.byteLength(source, 'utf8') > quickSourceLimit) return null;
  const document = nativeTemplate(source);
  if (document) return { name: document.name.trim(), native: true, projectId: undefined };
  if (!upstreamPilot) return null;
  try {
    const project = studioProject(source);
    return { name: project.name, native: false, projectId: project.id };
  } catch { return null; }
}

const approvalInput = z.strictObject({
  revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
  packageSha256: z.string().regex(/^[a-f0-9]{64}$/),
  changeRequest: z.string().trim().min(1).max(1000).optional(),
});
function sameGraphicsScope(user: User, scope: NonNullable<Candidate['scope']>) {
  return user.isActive && !user.deletedAt && user.stationId === scope.stationId &&
    user.departmentId === scope.departmentId &&
    (!Array.isArray(user.stationScopeIds) || user.stationScopeIds.includes(scope.stationId));
}
function hasVerifiedPackage(candidate: Candidate): candidate is Candidate & Required<Pick<Candidate, 'artifactRef' | 'evidence' | 'source'>> {
  const { evidence, artifactRef, id, revision, sha256, source } = candidate;
  return !!artifactRef && !!evidence && typeof source === 'string' && evidence.candidateId === id && evidence.revision === revision &&
    evidence.sourceSha256 === sha256 && createHash('sha256').update(source).digest('hex') === sha256;
}

function scopedReviewCandidate(db: NewsroomDatabase, actor: AuthContext, owner: string, id: string) {
  if (!ENTITY_ID_PATTERN.test(owner) || !z.uuid().safeParse(id).success) return null;
  const candidate = parseCandidates(db.getMeta(candidateKey(owner))).find(item => item.id === id);
  const scope = candidate?.scope;
  const author = db.getRow('users', owner)?.d as User | undefined;
  if (!candidate || !scope || !author || !sameGraphicsScope(author, scope) ||
      !sameGraphicsScope(actor.user, scope) || !moduleAllowed(actor, 'media', scope.stationId) ||
      actor.moduleScopeAllowed?.('media', scope.stationId) === false) return null;
  return withSource(db, owner, candidate);
}

type ApprovedGraphicsIndexItem = {
  editorial?: GraphicDefaults;
  id: string; ownerId: string; revision: number; name: string;
  templateId?: string; category?: string; folder?: 'active' | 'archive';
  reviewedByName: string; reviewedAt: string; selfApproved?: true;
};
const approvedIndexKey = (scope: NonNullable<Candidate['scope']>) =>
  'graphicsStudio.approved.scope:' + JSON.stringify([scope.stationId, scope.departmentId]);
// A stable public grouping across renames without exposing the private draft identifier.
const templateIdentity = (scope: GraphicsScope, owner: string, draftId: string) => createHash('sha256')
  .update(JSON.stringify([scope.stationId, scope.departmentId, owner, draftId])).digest('hex');
const parseApprovedIndex = (value: string | null): ApprovedGraphicsIndexItem[] =>
  value === null ? [] : JSON.parse(value);
const maxApproved = 4096;
const favoritesKey = (user: User) => 'graphicsStudio.favorites:' + JSON.stringify([user.id, user.stationId, user.departmentId]);
const archiveKey = (ref: ApprovedOgrafReference) => 'graphicsStudio.archived:' + JSON.stringify([ref.candidateId, ref.revision]);
export function isArchivedOgraf(db: NewsroomDatabase, ref: ApprovedOgrafReference): boolean {
  return db.getMeta(archiveKey(ref)) !== null;
}
function approvedIndexScope(actor: AuthContext) {
  const { stationId, departmentId } = actor.user;
  if (!stationId || !departmentId) return null;
  const scope = { stationId, departmentId };
  return sameGraphicsScope(actor.user, scope) && moduleAllowed(actor, 'media', stationId) &&
    actor.moduleScopeAllowed?.('media', stationId) !== false ? scope : null;
}
function approvedOriginalAuthorIsInScope(db: NewsroomDatabase, ownerId: string, scope: NonNullable<Candidate['scope']>) {
  const author = db.getRow('users', ownerId)?.d as User | undefined;
  return author ? sameGraphicsScope(author, scope) : false;
}

// This is an owner's private field rehearsal, never a source of approved pins.
// Neither the owner nor the candidate set is supplied by the client.
function rehearsalCandidates(db: NewsroomDatabase, actor: AuthContext) {
  const scope = approvedIndexScope(actor);
  if (!scope || assignedWorkOnly(actor.can) || !actor.can('media.view') || !actor.can('media.graphics_design') ||
      !actor.can('news.create') || !actor.can('news.view') || !moduleAllowed(actor, 'news', scope.stationId) ||
      actor.moduleScopeAllowed?.('news', scope.stationId) === false) return [];
  const owner = actor.user.id;
  const drafts = new Map(parseDrafts(db.getMeta(ownerKey(owner))).map(draft => [draft.id, draft]));
  return parseCandidates(db.getMeta(candidateKey(owner))).flatMap(candidate => {
    const { id, revision, draftId, artifactRef, evidence } = candidate;
    const draft = drafts.get(draftId);
    if (candidate.state !== 'verified_evidence' || !artifactRef || !evidence ||
        candidate.scope?.stationId !== scope.stationId || candidate.scope.departmentId !== scope.departmentId ||
        !draft || !ownsDraft(actor.user, draft) || (draft.folder ?? 'active') !== 'active' || draft.revision !== revision ||
        evidence.candidateId !== id || evidence.revision !== revision || evidence.sourceSha256 !== candidate.sha256) return [];
    const saved = withSource(db, owner, draft);
    if (!saved || saved.source !== withSource(db, owner, candidate)?.source) return [];
    const fields = ografEditorialFieldsSchema.safeParse(evidence.editorialFields);
    if (!fields.success) return [];
    return [{ artifactRef, evidence, source: saved.source, item: { id, revision, draftId, name: draft.name, fields: fields.data } }];
  });
}

function scopedApprovedCandidate(db: NewsroomDatabase, scope: GraphicsScope, id: string, revision?: number) {
  const indexed = parseApprovedIndex(db.getMeta(approvedIndexKey(scope))).find(item =>
    item.id === id && (revision === undefined || revision === item.revision));
  if (!indexed || !approvedOriginalAuthorIsInScope(db, indexed.ownerId, scope)) return null;
  const candidate = withSource(db, indexed.ownerId, parseCandidates(db.getMeta(candidateKey(indexed.ownerId))).find(item =>
    item.id === id && item.state === 'approved' && item.revision === indexed.revision &&
    item.scope?.stationId === scope.stationId && item.scope?.departmentId === scope.departmentId));
  if (!candidate?.review || !hasVerifiedPackage(candidate)) return null;
  // Keep decisions valid after a policy change, but never infer an exception from an owner ID alone.
  if (candidate.review.by === indexed.ownerId && (!candidate.review.selfApproved || !indexed.selfApproved)) return null;
  return { indexed, candidate };
}

export const approvedOgrafReferenceSchema = z.strictObject({
  candidateId: z.uuid(), revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER),
});

function approvedForTarget(db: NewsroomDatabase, actor: AuthContext, ref: ApprovedOgrafReference,
  target: { stationId?: unknown; ownerStationId?: unknown }) {
  const scope = approvedIndexScope(actor);
  if (!scope || !actor.can('media.view') || assignedWorkOnly(actor.can) ||
      (target.stationId ?? target.ownerStationId) !== scope.stationId ||
      (target.ownerStationId != null && target.ownerStationId !== scope.stationId)) return null;
  return scopedApprovedCandidate(db, scope, ref.candidateId, ref.revision);
}

export function canAttachApprovedOgraf(db: NewsroomDatabase, actor: AuthContext, ref: ApprovedOgrafReference,
  target: { stationId?: unknown; ownerStationId?: unknown }) {
  return approvedForTarget(db, actor, ref, target) !== null;
}

export function approvedEditorialFieldsForTarget(db: NewsroomDatabase, actor: AuthContext, ref: ApprovedOgrafReference,
  target: { stationId?: unknown; ownerStationId?: unknown }) {
  return approvedForTarget(db, actor, ref, target)?.candidate.evidence?.editorialFields ?? null;
}

// A rundown may name only an active package in the caller's approved library.
// Keep the private project and review metadata inside this module.
export function approvedRundownDesign(db: NewsroomDatabase, actor: AuthContext, ref: ApprovedOgrafReference,
  target: { stationId?: unknown; ownerStationId?: unknown }, includeDocument: boolean) {
  const approved = approvedForTarget(db, actor, ref, target);
  if (!approved || approved.indexed.folder === 'archive' || isArchivedOgraf(db, ref)) return null;
  const { editorialFields, packageSha256, build, packageSize, sourceSha256 } = approved.candidate.evidence;
  const fields = ografEditorialFieldsSchema.safeParse(editorialFields);
  if (!fields.success || !/^[a-f0-9]{64}$/.test(packageSha256)) return null;
  const document = includeDocument && build === nativeFormat ? nativeTemplate(approved.candidate.source) : null;
  if (includeDocument && build === nativeFormat && (!document || !nativeFields(document))) return null;
  return { fields: fields.data, packageSha256, format: build === nativeFormat ? nativeFormat : 'ograf', document,
    receipt: { artifactRef: approved.candidate.artifactRef, packageSize, packageSha256, sourceSha256 } };
}
// Server-only validation of an unchanged pin already persisted on an editorial item.
// This does not grant library access or return a template to the reviewer.
export function storedEditorialOgrafEvidence(db: NewsroomDatabase, actor: AuthContext, ref: ApprovedOgrafReference,
  stationId: string, authority: 'episodes.edit' | 'news.approve' | 'bulletins.edit' | 'bulletins.approve') {
  const departmentId = actor.user.departmentId;
  const scope = departmentId ? { stationId, departmentId } : null;
  if (!scope || !sameGraphicsScope(actor.user, scope) || assignedWorkOnly(actor.can) ||
      !actor.can(authority)) return null;
  return scopedApprovedCandidate(db, scope, ref.candidateId, ref.revision)?.candidate.evidence ?? null;
}

function previewDocument(candidate: Candidate & { source: string }) {
  if (candidate.evidence?.build !== nativeFormat) return {};
  return { document: nativeTemplate(candidate.source) };
}

function libraryRevision(db: NewsroomDatabase, actor: AuthContext, id: string, revision: string) {
  const scope = approvedIndexScope(actor);
  if (!scope || !z.uuid().safeParse(id).success || !/^[1-9]\d{0,15}$/.test(revision) ||
      !Number.isSafeInteger(Number(revision))) return null;
  return scopedApprovedCandidate(db, scope, id, Number(revision));
}

export function graphicsStudioDraftsRouter(db: NewsroomDatabase, upstreamPilot = false, studioUrl?: string, workerDirectory?: string) {
  const router = Router();
  const validProgram = (actor: AuthContext, id: string) => {
    const program = db.getRow('programs', id)?.d;
    return !!program && !program.deletedAt && (program.stationId ?? program.ownerStationId) === actor.user.stationId &&
      (!program.ownerStationId || program.ownerStationId === actor.user.stationId) && canRead(actor, 'programs', program);
  };
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router.use(requireAuth, requirePermission('media.view'), requireModule('media'));
  router.use((req, res, next) => {
    if (assignedWorkOnly(req.auth!.can)) {
      res.status(403).json({ error: 'صلاحيات حسابك لا تتيح مسودات استوديو الجرافيك.' });
      return;
    }
    next();
  });

  // A design embeds a copy that may be reused across shows. A one-off or
  // time-limited playout permission cannot authorize a reusable resource.
  router.get('/design-media/:mediaId', requirePermission('media.graphics_design'), (req, res) => {
    const actor = req.auth!;
    if (!upstreamPilot || !graphicsStudioPolicy(db, studioUrl, workerDirectory).enabled) {
      return res.status(403).json({ error: 'الاستوديو غير متاح.' });
    }
    if (!actor.user.stationId) {
      return res.status(403).json({ error: 'لإدراج مواد من المكتبة، يلزم ربط حساب المصمّم بمحطة أولًا.' });
    }
    const mediaId = req.params.mediaId;
    const asset = typeof mediaId === 'string' && ENTITY_ID_PATTERN.test(mediaId) ? db.getRow('media', mediaId)?.d : null;
    const unavailable = () => res.status(404).json({ error: 'الملف غير متاح لهذه المحطة أو خارج نطاق الحساب.' });
    if (!asset || asset.deletedAt || asset.trashedAt || asset.privateMessageMedia || !['IMAGE', 'VIDEO'].includes(asset.mediaType) ||
        !canRead(actor, 'media', asset, (c, id) => db.getRow(c, id)?.d)) return unavailable();
    const path = asset.fileUrl || asset.url;
    const id = typeof path === 'string' ? /^\/api\/v1\/media\/files\/([\w-]+)$/.exec(path)?.[1] : undefined;
    const source = id && studioMediaUpload(db, actor, id, asset);
    if (!source) return unavailable();
    const record = source.upload;
    const types = asset.mediaType === 'IMAGE' ? ['image/jpeg', 'image/png', 'image/webp'] : ['video/mp4', 'video/webm'];
    if (!types.includes(record.mimeType.split(';')[0].trim().toLowerCase())) return unavailable();
    if (source.active.some(item => mediaRightsIssue(item) || item.rights?.origin === 'ONE_TIME' || item.rights?.expiresAt)) {
      return res.status(409).json({ error: 'يتطلب القالب مادة مسموحًا بإعادة استخدامها دون قيد زمني.' });
    }
    const maxDesignSize = (asset.mediaType === 'IMAGE' ? 10 : 20) * 1024 * 1024;
    if (!Number.isSafeInteger(record.sizeBytes) || record.sizeBytes <= 0 || record.sizeBytes > maxDesignSize) {
      return res.status(413).json({ error: 'اختر صورة حتى ١٠ ميغابايت أو مقطع فيديو حتى ٢٠ ميغابايت.' });
    }
    res.json({ id: record.id, size: record.sizeBytes, mime: record.mimeType });
  });

  // A kit refers to frozen approvals. Neither private drafts nor their files are replicated.
  const kitKey = (scope: GraphicsScope) => 'graphicsStudio.kit:' + JSON.stringify([scope.stationId, scope.departmentId]);
  const ink = z.string().regex(/^#[\da-f]{6}$/i);
  const kit = z.strictObject({
    revision: z.int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
    background: ink, foreground: ink, accent: ink,
    references: z.array(approvedOgrafReferenceSchema).max(24),
  }).refine(k => k.foreground.toLowerCase() !== k.background.toLowerCase() &&
    new Set(k.references.map(r => r.candidateId)).size === k.references.length);
  const emptyKit = JSON.stringify({ revision: 0, background: '#075985', foreground: '#ffffff', accent: '#14b8a6', references: [] });
  function kitView(actor: AuthContext, scope: GraphicsScope, data: z.infer<typeof kit>) {
    const references = data.references.flatMap(ref => {
      const approved = scopedApprovedCandidate(db, scope, ref.candidateId, ref.revision);
      if (!approved || approved.indexed.folder === 'archive' || approved.candidate.evidence?.build !== nativeFormat) return [];
      return [{ ...ref, name: approved.indexed.name }];
    });
    return { ...data, references, canManage: actor.can('media.graphics_approve') };
  }
  router.get('/brand-kit', (req, res) => {
    const actor = req.auth!;
    const scope = approvedIndexScope(actor);
    if (!scope || !(actor.can('media.graphics_design') || actor.can('media.graphics_approve'))) return res.sendStatus(403);
    return res.json(kitView(actor, scope, kit.parse(JSON.parse(db.getMeta(kitKey(scope)) ?? emptyKit))));
  });
  router.put('/brand-kit', requirePermission('media.graphics_approve'), (req, res) => {
    const input = kit.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    const outcome = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
      const scope = actor && approvedIndexScope(actor);
      if (!actor || !scope || !actor.can('media.graphics_approve') || !actor.can('media.view') || assignedWorkOnly(actor.can)) return 403;
      const key = kitKey(scope);
      const previous = kit.parse(JSON.parse(db.lockMeta(key, emptyKit) ?? emptyKit));
      if (previous.revision !== input.data.revision) return 409;
      const next = { ...input.data, revision: previous.revision + 1 };
      const view = kitView(actor, scope, next);
      if (view.references.length !== next.references.length) return 409;
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'GRAPHICS_BRAND_KIT', 'GRAPHICS_TEMPLATE', key, 'INFO',
        'تحديث هوية القسم · النسخة ' + next.revision + ' · عدد القوالب ' + next.references.length, req.ip);
      return view;
    });
    return typeof outcome === 'number' ? res.sendStatus(outcome) : res.json(outcome);
  });
  router.get('/brand-kit/:candidate', requirePermission('media.graphics_design'), (req, res) => {
    const scope = approvedIndexScope(req.auth!);
    if (!scope) return res.sendStatus(403);
    const saved = kit.parse(JSON.parse(db.getMeta(kitKey(scope)) ?? emptyKit));
    if (req.query.version !== String(saved.revision)) return res.sendStatus(409);
    const ref = saved.references.find(r => r.candidateId === req.params.candidate);
    const approved = ref && scopedApprovedCandidate(db, scope, ref.candidateId, ref.revision);
    if (!approved || approved.indexed.folder === 'archive' || approved.candidate.evidence?.build !== nativeFormat) return res.sendStatus(404);
    const doc = nativeTemplate(approved.candidate.source);
    return doc && nativeFields(doc) ? res.json(doc) : res.sendStatus(409);
  });

  router.get('/library', (req, res) => {
    const actor = req.auth!;
    const scope = approvedIndexScope(actor);
    const query = libraryQuery.safeParse(req.query);
    if (!query.success || query.data.folder === 'trash') return res.sendStatus(400);
    if (!scope) return res.json({ items: [] });
    const favorites = new Set<string>(JSON.parse(db.getMeta(favoritesKey(actor.user)) ?? '[]'));
    const authors = new Map<string, boolean>();
    const legacy = new Map<string, Map<string, string>>();
    const versions = new Map<string, number>();
    const items = parseApprovedIndex(db.getMeta(approvedIndexKey(scope)))
      .filter(({ ownerId }) => {
        if (!authors.has(ownerId)) authors.set(ownerId, approvedOriginalAuthorIsInScope(db, ownerId, scope));
        return authors.get(ownerId);
      }).map(({ ownerId, editorial, ...item }) => {
        if (!item.templateId) {
          if (!legacy.has(ownerId)) legacy.set(ownerId, new Map(parseCandidates(db.getMeta(candidateKey(ownerId)))
            .map(candidate => [candidate.id, templateIdentity(scope, ownerId, candidate.draftId)])));
          item.templateId = legacy.get(ownerId)?.get(item.id);
        }
        if (item.templateId) versions.set(item.templateId, (versions.get(item.templateId) ?? 0) + 1);
        const defaults = editorial?.programId && !validProgram(actor, editorial.programId)
          ? { ...editorial, programId: undefined, segmentType: undefined } : editorial;
        return { ...item, ...(defaults && { editorial: defaults }), status: 'approved', favorite: favorites.has(item.id) };
      });
    const page = graphicsPage(items, query.data);
    if (!page.page) return res.json(page);
    const counts = graphicsUsage(db, actor, scope.stationId, page.items);
    return res.json({ ...page, items: page.items.map(item => ({ ...item, usageCount: counts.get(item.id) ?? 0,
      revisionCount: item.templateId ? versions.get(item.templateId) : 1 })) });
  });

  router.post('/library/:candidate/manage', (req, res) => {
    const actor = req.auth!;
    const scope = approvedIndexScope(actor);
    const id = String(req.params.candidate);
    const parsed = managementInput.safeParse(req.body);
    if (!parsed.success || ['trash', 'duplicate'].includes(parsed.data.action)) return res.sendStatus(400);
    const input = parsed.data;
    if (input.action !== 'favorite' && !actor.can('media.graphics_approve')) return res.sendStatus(403);
    if (!scope || !z.uuid().safeParse(id).success) return res.sendStatus(404);
    const result = db.transaction(() => {
      const key = approvedIndexKey(scope);
      const items = parseApprovedIndex(db.lockMeta(key));
      const item = items.find(entry => entry.id === id);
      if (!item || !approvedOriginalAuthorIsInScope(db, item.ownerId, scope)) return 404;
      if (item.revision !== input.revision) return 409;
      if (input.action === 'favorite') {
        const privateKey = favoritesKey(actor.user);
        const favorites = new Set<string>(JSON.parse(db.lockMeta(privateKey, '[]')!));
        if (input.favorite) favorites.add(id);
        else favorites.delete(id);
        db.setMeta(privateKey, JSON.stringify([...favorites]));
      } else {
        if (input.action === 'categorize') item.category = input.category || undefined;
        else {
          const ref = archiveKey({ candidateId: id, revision: item.revision });
          item.folder = input.action === 'archive' ? 'archive' : 'active';
          if (item.folder === 'archive') db.setMeta(ref, new Date().toISOString());
          else db.deleteMeta(ref);
        }
        db.setMeta(key, JSON.stringify(items));
        recordAuditEntry(db, actor.user, 'GRAPHICS_STUDIO_LIBRARY', 'GRAPHICS_TEMPLATE', id, 'INFO',
          input.action + ' · ' + item.revision + ' · ' + scope.stationId + ' · ' + scope.departmentId, req.ip);
      }
      return 200;
    });
    return result === 200 ? res.json({ ok: true }) : res.sendStatus(result);
  });

  router.get('/library/:candidate/editorial-fields', (req, res) => {
    const scope = approvedIndexScope(req.auth!);
    const id = String(req.params.candidate);
    if (!scope || !z.uuid().safeParse(id).success) return res.sendStatus(404);
    const approved = scopedApprovedCandidate(db, scope, id);
    if (!approved) return res.sendStatus(404);
    // A missing field schema from an older receipt cannot imply a writable form.
    return res.json({ revision: approved.candidate.revision, fields: approved.candidate.evidence?.editorialFields ?? null,
      ...previewDocument(approved.candidate) });
  });

  // Library and editorial screens rehearse a frozen approval. No story content,
  // draft identifier, owner or station supplied by the browser is used here.
  router.get('/library/:candidate/rehearsal/:revision', async (req, res) => {
    const { candidate: id, revision } = req.params;
    const actor = req.auth!;
    const approved = libraryRevision(db, actor, id, revision);
    if (!approved) return res.sendStatus(404);
    const fallback = (status: number, error: string) => res.status(status).json({
      error, code: 'OGRAF_REHEARSAL_POSTER_ONLY', fallback: 'poster',
    });
    const privateSource = 'تجربة المشروع الخارجي تتطلب حساب صاحبه وصلاحية رفع الوسائط. يمكنك عرض صورة القالب المعتمدة.';
    const { artifactRef, evidence } = approved.candidate;
    if (evidence.build !== nativeFormat && (approved.indexed.ownerId !== actor.user.id || !actor.can('media.graphics_design'))) {
      return fallback(403, privateSource);
    }
    try {
      await readGraphicsCertificationArtifact(db.dataDir, artifactRef, evidence.packageSize, evidence.packageSha256);
    } catch { return fallback(409, 'تعذّر التحقق من سلامة حزمة القالب المعتمدة.'); }
    const current = currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId });
    if (!current?.can('media.view') || assignedWorkOnly(current.can) || !moduleAllowed(current, 'media')) return res.sendStatus(403);
    const latest = libraryRevision(db, current, id, revision);
    if (!latest) return res.sendStatus(404);
    const { candidate, indexed } = latest;
    if (candidate.artifactRef !== artifactRef || candidate.evidence.packageSha256 !== evidence.packageSha256 ||
        candidate.evidence.sourceSha256 !== evidence.sourceSha256 || candidate.evidence.build !== evidence.build ||
        indexed.ownerId !== approved.indexed.ownerId) return res.sendStatus(409);
    const fields = ografEditorialFieldsSchema.safeParse(candidate.evidence.editorialFields);
    if (!fields.success) return fallback(409, 'لا تتوفر حقول صالحة لتجربة هذه النسخة.');
    if (evidence.build === nativeFormat) {
      // Share only the normalized, data-only document already available via editorial-fields.
      const document = nativeTemplate(candidate.source);
      if (!document || !nativeFields(document)) return res.sendStatus(409);
      return res.json({ studioUrl: '', source: JSON.stringify(document), fields: fields.data });
    }
    if (indexed.ownerId !== current.user.id || !current.can('media.graphics_design')) return fallback(403, privateSource);
    const policy = graphicsStudioPolicy(db, studioUrl, workerDirectory);
    if (!upstreamPilot || !policy.enabled) {
      return fallback(403, 'الاستوديو الخارجي غير متاح. يمكنك عرض صورة القالب المعتمدة.');
    }
    return res.json({ studioUrl: policy.studioUrl, source: candidate.source, fields: fields.data });
  });

  let activePosters = 0;
  router.get('/library/:candidate/poster/:revision', async (req, res) => {
    const { candidate: id, revision } = req.params;
    const approved = libraryRevision(db, req.auth!, id, revision);
    if (!approved) return res.sendStatus(404);
    if (activePosters >= 4) return res.sendStatus(429);
    activePosters++;
    try {
      const candidate = approved.candidate;
      const bytes = await readGraphicsCertificationArtifact(db.dataDir, candidate.artifactRef,
        candidate.evidence.packageSize, candidate.evidence.packageSha256);
      const image = await readApprovedGrafPoster(bytes);
      if (!image || libraryRevision(db, req.auth!, id, revision)?.candidate.artifactRef !== candidate.artifactRef) {
        return res.sendStatus(404);
      }
      res.set('X-Content-Type-Options', 'nosniff');
      res.set('Cross-Origin-Resource-Policy', 'same-origin');
      res.set('Content-Security-Policy', "default-src 'none'; sandbox");
      return res.type('png').send(image);
    } catch { return res.sendStatus(409); }
    finally { activePosters--; }
  });

  router.get('/library/:candidate/package', async (req, res) => {
    const scope = approvedIndexScope(req.auth!);
    const id = String(req.params.candidate);
    if (!scope || !z.uuid().safeParse(id).success) return res.sendStatus(404);
    const approved = scopedApprovedCandidate(db, scope, id);
    if (!approved) return res.sendStatus(404);
    const { indexed, candidate } = approved;
    if (req.query.revision !== undefined && req.query.revision !== String(candidate.revision)) return res.sendStatus(409);
    try {
      const bytes = await readGraphicsCertificationArtifact(db.dataDir, candidate.artifactRef,
        candidate.evidence.packageSize, candidate.evidence.packageSha256);
      if (!approvedOriginalAuthorIsInScope(db, indexed.ownerId, scope)) return res.sendStatus(404);
      res.set('X-Madar-Package-Sha256', candidate.evidence.packageSha256);
      res.set('X-Madar-Package-Revision', String(candidate.revision));
      res.set('X-Content-Type-Options', 'nosniff');
      return res.attachment(candidate.evidence.build === nativeFormat ? 'madar-template.zip' : 'approved-graphics.ograf.zip')
        .type('application/octet-stream').send(bytes);
    } catch { return res.sendStatus(409); }
  });

  router.put('/editorial-defaults', requirePermission('system.settings'), (req, res) => {
    const parsed = approvedOgrafReferenceSchema.extend({ editorial: graphicDefaultsSchema }).safeParse(req.body);
    if (!parsed.success) return res.sendStatus(400);
    const { candidateId, revision, editorial } = parsed.data;
    const result = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
      const scope = actor && approvedIndexScope(actor);
      if (!actor || !scope || !actor.can('system.settings') || !actor.can('media.view') || assignedWorkOnly(actor.can)) return 403;
      const key = approvedIndexKey(scope);
      const items = parseApprovedIndex(db.lockMeta(key));
      const target = items.find(item => item.id === candidateId && item.revision === revision && item.folder !== 'archive');
      const approved = target && scopedApprovedCandidate(db, scope, candidateId, revision);
      const fields = approved?.candidate.evidence?.editorialFields;
      if (!target || !fields) return 404;
      if ((target.editorial?.version ?? 0) !== editorial.version) return 409;
      if ([editorial.programId, target.editorial?.programId].some(id => id && !validProgram(actor, id))) return 403;
      if (editorial.mappings.some(entry => !fields.some(field => field.key === entry.key))) return 400;
      target.editorial = { ...editorial, version: editorial.version + 1 };
      db.setMeta(key, JSON.stringify(items));
      recordAuditEntry(db, actor.user, 'GRAPHICS_STUDIO_DEFAULTS', 'GRAPHICS_TEMPLATE', candidateId, 'INFO',
        'تعديل اقتراح القالب ومصادر الحقول · ' + revision + ' · ' + scope.stationId + ' · ' + scope.departmentId, req.ip);
      return target.editorial;
    });
    return typeof result === 'number' ? res.sendStatus(result) : res.json(result);
  });

  const maySelfApprove = (actor: AuthContext, hold = false) =>
    isGraphicsSystemAdmin(actor.user) && actor.can('media.graphics_approve') &&
      !graphicsStudioPolicy(db, studioUrl, workerDirectory, hold).requireIndependentReview;

  // Package verification reads the file asynchronously. Recheck the session, permissions
  // and policy afterwards, locking the session and policy when recording a decision.
  const currentReviewer = (req: Request, owner: string, hold = false) => {
    const { user, sessionId } = req.auth!;
    const actor = currentBusinessActor(db, { userId: user.id, sessionId }, hold);
    if (!actor?.can('media.view') || !actor.can('media.graphics_approve') || assignedWorkOnly(actor.can) ||
        !moduleAllowed(actor, 'media') || (owner === user.id && !maySelfApprove(actor, hold))) return null;
    return actor;
  };

  router.get('/review-queue', requirePermission('media.graphics_approve'), (req, res) => {
    const scope = approvedIndexScope(req.auth!);
    if (!scope) return res.json({ items: [] });
    const canSelfApprove = maySelfApprove(req.auth!);
    const items = parseReviewQueue(db.getMeta(reviewQueueKey(scope)))
      .filter(item => item.ownerId === req.auth!.user.id ? canSelfApprove : approvedOriginalAuthorIsInScope(db, item.ownerId, scope));
    return res.json({ items, ...(canSelfApprove && { canSelfApprove }) });
  });

  const reviewPath = '/review/:owner/:candidate';
  const requiredReviewer = requirePermission('media.graphics_approve');
  router.get(reviewPath, requiredReviewer, (req, res) => {
    const owner = String(req.params.owner);
    if (owner === req.auth!.user.id && !maySelfApprove(req.auth!)) return res.sendStatus(403);
    const candidate = scopedReviewCandidate(db, req.auth!, owner, String(req.params.candidate));
    if (!candidate) return res.sendStatus(404);
    if (candidate.state !== 'verified_evidence' || !hasVerifiedPackage(candidate)) return res.sendStatus(409);
    return res.json({ ...candidateSummary(candidate), packageSha256: candidate.evidence.packageSha256, ...previewDocument(candidate) });
  });
  router.get(reviewPath + '/package', requiredReviewer, async (req, res) => {
    const owner = String(req.params.owner);
    if (owner === req.auth!.user.id && !maySelfApprove(req.auth!)) return res.sendStatus(403);
    const candidate = scopedReviewCandidate(db, req.auth!, owner, String(req.params.candidate));
    if (!candidate) return res.sendStatus(404);
    try {
      const artifact = await readVerifiedGraphicsArtifact(db, owner, candidate.id);
      if (!artifact) return res.sendStatus(409);
      const reviewer = currentReviewer(req, owner);
      if (!reviewer) return res.sendStatus(403);
      const latest = scopedReviewCandidate(db, reviewer, owner, candidate.id);
      if (latest?.state !== 'verified_evidence' || latest.artifactRef !== candidate.artifactRef ||
          latest.evidence?.packageSha256 !== artifact.evidence.packageSha256) return res.sendStatus(409);
      res.set('X-Content-Type-Options', 'nosniff');
      return res.attachment(artifact.evidence.build === nativeFormat ? 'madar-template.zip' : 'graphics-review.ograf.zip')
        .type('application/octet-stream').send(artifact.bytes);
    } catch { return res.sendStatus(409); }
  });
  router.post(reviewPath, requiredReviewer, async (req, res) => {
    const owner = String(req.params.owner);
    const self = owner === req.auth!.user.id;
    if (self && !maySelfApprove(req.auth!)) return res.sendStatus(403);
    const input = approvalInput.safeParse(req.body);
    if (!input.success) return res.sendStatus(400);
    if (self && input.data.changeRequest !== undefined) return res.sendStatus(403);
    const candidate = scopedReviewCandidate(db, req.auth!, owner, String(req.params.candidate));
    if (!candidate) return res.sendStatus(404);
    if (candidate.revision !== input.data.revision || candidate.evidence?.packageSha256 !== input.data.packageSha256) {
      return res.sendStatus(409);
    }
    try {
      if (!await readVerifiedGraphicsArtifact(db, owner, candidate.id)) return res.sendStatus(409);
    } catch { return res.sendStatus(409); }
    const result = db.transaction(() => {
      const reviewer = currentReviewer(req, owner, true);
      if (!reviewer) return 'forbidden';
      const actor = reviewer.user;
      const key = candidateKey(owner);
      const entries = parseCandidates(db.lockMeta(key));
      const index = entries.findIndex(item => item.id === candidate.id && item.revision === input.data.revision &&
        item.state === 'verified_evidence' && item.evidence?.packageSha256 === input.data.packageSha256 &&
        item.artifactRef === candidate.artifactRef);
      const matched = index < 0 ? null : scopedReviewCandidate(db, reviewer, owner, candidate.id);
      if (!matched || !hasVerifiedPackage(matched)) return null;
      const scope = entries[index].scope;
      if (!scope) return null;
      const keyForReview = reviewQueueKey(scope);
      const pending = parseReviewQueue(db.lockMeta(keyForReview, '[]'));
      const exception = self ? { selfApproved: true as const } : {};
      const review = { by: actor.id, name: actor.fullName, at: new Date().toISOString(), ...exception };
      if (input.data.changeRequest !== undefined) {
        const returned: Candidate = { ...entries[index], state: 'changes_requested', review, changeRequest: input.data.changeRequest };
        entries[index] = returned;
        db.setMeta(key, JSON.stringify(entries));
        db.setMeta(keyForReview, JSON.stringify(pending.filter(item => item.id !== returned.id)));
        return candidateSummary(returned);
      }
      const libraryKey = approvedIndexKey(scope);
      const indexed = parseApprovedIndex(db.lockMeta(libraryKey, '[]'));
      if (indexed.length >= maxApproved) return null;
      const approved: Candidate = { ...entries[index], state: 'approved', review };
      const libraryItem: ApprovedGraphicsIndexItem = {
        id: approved.id, ownerId: owner, revision: approved.revision, name: approved.name,
        templateId: templateIdentity(scope, owner, approved.draftId),
        reviewedByName: review.name, reviewedAt: review.at, category: approved.category, ...exception,
      };
      db.setMeta(libraryKey, JSON.stringify([libraryItem, ...indexed]));
      db.setMeta(keyForReview, JSON.stringify(pending.filter(item => item.id !== approved.id)));
      entries[index] = approved;
      db.setMeta(key, JSON.stringify(entries));
      if (self) recordAuditEntry(db, actor, 'GRAPHICS_STUDIO_SELF_APPROVED', 'GRAPHICS_TEMPLATE', approved.id, 'INFO',
        'اعتماد مدير النظام لقالب من إنشائه · النسخة ' + approved.revision +
        ' · المحطة ' + scope.stationId + ' · القسم ' + scope.departmentId, req.ip);
      return { ...candidateSummary(approved), reviewedBy: review.by, reviewedByName: review.name, reviewedAt: review.at, ...exception };
    });
    if (result === 'forbidden') return res.sendStatus(403);
    return result ? res.json(result) : res.sendStatus(409);
  });
  router.use(requirePermission('media.graphics_design'));

  router.get(['/rehearsal/items', '/rehearsal/items/:draftId/:revision'],
    requirePermission('news.create'), requirePermission('news.view'), requireModule('news'), async (req, res) => {
    const actor = req.auth!;
    const { draftId, revision } = req.params;
    const verified = new Map<string, string>();
    // Verify one private archive at a time. A missing or damaged archive
    // excludes that revision without disclosing internal storage information.
    for (const { artifactRef, evidence, item } of rehearsalCandidates(db, actor)) {
      if (draftId && (item.draftId !== draftId || String(item.revision) !== revision)) continue;
      try {
        await readGraphicsCertificationArtifact(db.dataDir, artifactRef, evidence.packageSize, evidence.packageSha256);
        verified.set(item.id, artifactRef + ':' + evidence.packageSha256);
      } catch { /* Unavailable for rehearsal. */ }
    }
    if (!verified.size) return draftId ? res.sendStatus(404) : res.json({ items: [] });
    // A reviewer may have decided, the draft may have changed, or the owner
    // lost scope while the bytes were being checked.
    const current = currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId });
    if (!current) return res.sendStatus(403);
    const matches = rehearsalCandidates(db, current)
      .filter(entry => verified.get(entry.item.id) === entry.artifactRef + ':' + entry.evidence.packageSha256);
    if (!draftId) return res.json({ items: matches.map(entry => entry.item) });
    if (!matches.length) return res.sendStatus(404);
    const { item, source } = matches[0];
    const policy = graphicsStudioPolicy(db, studioUrl, workerDirectory);
    return res.json({ studioUrl: policy.enabled && !nativeTemplate(source) ? policy.studioUrl : '', source, fields: item.fields });
  });

  router.get('/', async (req, res) => {
    const query = libraryQuery.safeParse(req.query);
    if (!query.success) return res.sendStatus(400);
    const ready = workerDirectory && await graphicsWorkerStatus(workerDirectory) === 'ready';
    const policy = graphicsStudioPolicy(db, studioUrl, workerDirectory);
    const user = req.auth!.user;
    const states = new Map(parseCandidates(db.getMeta(candidateKey(user.id)))
      .filter(item => !item.scope || sameGraphicsScope(user, item.scope))
      .map(item => [item.draftId + ':' + item.revision, item.state]));
    const items = parseDrafts(db.getMeta(ownerKey(user.id))).filter(item => ownsDraft(user, item)).map(item => {
      const state = states.get(item.id + ':' + item.revision);
      const status = !state ? 'draft' : state === 'approved' ? 'approved'
        : state === 'changes_requested' || state === 'certification_failed' ? 'returned' : 'review';
      return { ...summary(item), status };
    });
    res.json({ ...graphicsPage(items, query.data),
      ...(policy.enabled ? { studioUrl: policy.studioUrl } : {}),
      ...(policy.certificationEnabled && ready ? { isolatedCertification: true } : {}) });
  });
  router.get('/:id', (req, res) => {
    const user = req.auth!.user;
    const item = parseDrafts(db.getMeta(ownerKey(user.id))).find(item => item.id === req.params.id && ownsDraft(user, item));
    if (item?.fileType) return res.json(summary(item));
    const draft = withSource(db, user.id, item);
    return draft ? res.json({ ...summary(draft), source: draft.source }) : res.status(404).json({ error: missing });
  });

  const quotaExceeded = { status: 409, error: 'بلغت مساحة مصادر الجرافيك في المحطة حدّها.' } as const;
  const draftsFull = { status: 409, error: 'بلغت حدّ المسودات الخاصة، بما فيها الأرشيف والسلة.' } as const;
  const inactive = { status: 409, error: 'استعد المسودة من الأرشيف أو السلة أولًا.' } as const;
  const disabled = { status: 403, error: 'عطّل المدير إنشاء مشاريع OGraf الخارجية.' } as const;
  const stale = { status: 409, error: 'حُفظت مراجعة أحدث. أعد فتح المسودة قبل الحفظ.' } as const;
  const damaged = { status: 409, error: 'تعذّر التحقق من ملف المسودة.' } as const;
  router.get('/:id/project', (req, res) => {
    const user = req.auth!.user;
    const query = projectQuery.safeParse(req.query);
    if (!query.success || !ENTITY_ID_PATTERN.test(req.params.id)) return res.sendStatus(400);
    const result = db.transaction(() => {
      const item = parseDrafts(db.getMeta(ownerKey(user.id))).find(item => item.id === req.params.id && ownsDraft(user, item));
      if (!item) return { status: 404, error: missing } as const;
      if (item.revision !== query.data.revision) return stale;
      const bytes = readDraftFile(db, user.id, item);
      return bytes ? { bytes } : damaged;
    });
    if (!('bytes' in result)) return res.status(result.status).json({ error: result.error });
    return res.type('application/octet-stream').set('Content-Disposition', 'attachment; filename="madar-project.ogs"').send(result.bytes);
  });
  router.post('/:id/manage', (req, res) => {
    const user = req.auth!.user;
    const key = ownerKey(user.id);
    const parsed = managementInput.safeParse(req.body);
    if (!parsed.success) return res.sendStatus(400);
    const input = parsed.data;
    const result = db.transaction(() => {
      const drafts = parseDrafts(db.lockMeta(key));
      const item = drafts.find(draft => draft.id === req.params.id && ownsDraft(user, draft));
      if (!item) return { status: 404, error: missing } as const;
      if (item.revision !== input.revision) return { status: 409, error: 'تغيّرت المراجعة. حدّث القائمة أولًا.' } as const;
      if (input.action === 'duplicate') {
        if (drafts.length >= maxDrafts) return draftsFull;
        if (item.fileType) {
          if (!upstreamPilot || studioUrl && !graphicsStudioPolicy(db, studioUrl, workerDirectory, true).enabled) return disabled;
          if (!readDraftFile(db, user.id, item)) return damaged;
          // Preserve all embedded template references. Only the private catalogue name changes.
          const copy = { ...item, id: 'graphics-' + randomUUID(), name: ('نسخة ' + item.name).slice(0, 160),
            revision: 1, folder: 'active' as const, favorite: false, updatedAt: new Date().toISOString() };
          if (!storeDraft(db, user.id, drafts, [], copy)) return quotaExceeded;
          return { status: 201, draft: copy } as const;
        }
        const original = withSource(db, user.id, item);
        if (!original) return { status: 409, error: 'تعذّر التحقق من ملف المسودة.' } as const;
        const name = ('نسخة ' + item.name).slice(0, 100).replace(/[\uD800-\uDBFF]$/, '');
        const source = JSON.stringify({ ...JSON.parse(original.source), name });
        const project = readProject(source, upstreamPilot);
        if (!project) return { status: 400, error: 'تعذّر نسخ ملف المسودة. راجع حجمه وبنيته.' } as const;
        if (!project.native && studioUrl && !graphicsStudioPolicy(db, studioUrl, workerDirectory, true).enabled) return disabled;
        const copy = { id: 'graphics-' + randomUUID(), name, revision: 1, source, category: item.category,
          state: 'draft' as const, scope: draftScope(user), updatedAt: new Date().toISOString() };
        if (!storeDraft(db, user.id, drafts, [], copy)) return quotaExceeded;
        return { status: 201, draft: copy } as const;
      }
      if (input.action === 'favorite') item.favorite = input.favorite;
      else if (input.action === 'categorize') item.category = input.category || undefined;
      else item.folder = input.action === 'restore' ? 'active' : input.action;
      db.setMeta(key, JSON.stringify(drafts));
      return { status: 200, draft: item } as const;
    });
    return 'draft' in result ? res.status(result.status).json(summary(result.draft)) : res.status(result.status).json({ error: result.error });
  });
  function persist(actor: AuthContext, id: string, revision: number,
    input: { source: string; name: string; native: boolean; projectId?: string } |
      (Awaited<ReturnType<typeof inspectProjectFile>> & { bytes: Buffer; native: false })) {
    return db.transaction(() => {
      // Upload and ZIP verification can outlive a session, station assignment, or permission.
      const latest = currentBusinessActor(db, { userId: actor.user.id, sessionId: actor.sessionId }, true);
      if (!latest || !latest.can('media.view') || !latest.can('media.graphics_design') || !moduleAllowed(latest, 'media') ||
          assignedWorkOnly(latest.can) || latest.user.stationId !== actor.user.stationId || latest.user.departmentId !== actor.user.departmentId) {
        return { status: 403, error: 'تغيّر الحساب أو نطاق التصميم. احتفظ بنسخة محلية.' } as const;
      }
      const user = latest.user;
      const existing = parseDrafts(db.lockMeta(ownerKey(user.id), '[]'));
      const current = existing.find(item => item.id === id);
      if (current ? !ownsDraft(user, current) : revision !== 0) return { status: 404, error: missing } as const;
      if (current && revision !== current.revision) return stale;
      if ((current?.folder ?? 'active') !== 'active') return inactive;
      const kind = 'bytes' in input ? input.fileType : input.native ? 'native' : 'project';
      if (current) {
        const source = current.fileType ? undefined : withSource(db, user.id, current)?.source;
        const previous = source && readProject(source, true);
        if (!current.fileType && !previous) return damaged;
        if ((current.fileType ?? (previous && previous.native ? 'native' : 'project')) !== kind ||
            (current.projectId ?? (previous ? previous.projectId : undefined)) !== input.projectId) {
          return { status: 409, error: 'تغيّر المشروع أو المجموعة. نزّل الملف وافتحه كمسودة جديدة لحماية الأصل.' } as const;
        }
      }
      // Only allow a final external save of a previously external project after disable.
      if (!current && !input.native && studioUrl && !graphicsStudioPolicy(db, studioUrl, workerDirectory, true).enabled) return disabled;
      if (!current && existing.length >= maxDrafts) return draftsFull;
      const saved: Draft = { scope: draftScope(user), id, revision: revision + 1, state: 'draft', name: input.name,
        category: current?.category, favorite: current?.favorite, folder: current?.folder, updatedAt: new Date().toISOString(),
        ...('bytes' in input ? { fileType: input.fileType, projectId: input.projectId, byteLength: input.byteLength, sha256: input.sha256 }
          : { source: input.source }) };
      const frozen = current ? parseCandidates(db.getMeta(candidateKey(user.id))) : [];
      if (!storeDraft(db, user.id, existing, frozen, saved, 'bytes' in input ? input.bytes : undefined)) return quotaExceeded;
      return { draft: saved } as const;
    });
  }
  router.put('/:id/project', raw({ type: 'application/octet-stream', limit: maxProjectFile, inflate: false }), async (req, res) => {
    if (!upstreamPilot) return res.status(disabled.status).json({ error: disabled.error });
    const query = projectQuery.safeParse(req.query);
    const id = String(req.params.id);
    if (!query.success || !ENTITY_ID_PATTERN.test(id) || !req.is('application/octet-stream') || !Buffer.isBuffer(req.body)) {
      return res.status(400).json({ error: 'تحقّق من ملف التصميم ورقم المراجعة.' });
    }
    const project = await inspectProjectFile(req.body).catch(() => null);
    if (!project) return res.status(400).json({ error: 'ملف المشروع أو المجموعة غير صالح أو تالف. بقيت النسخة السابقة كما هي.' });
    const result = persist(req.auth!, id, query.data.revision, { ...project, bytes: req.body, native: false });
    return 'draft' in result ? res.json(summary(result.draft)) : res.status(result.status).json({ error: result.error });
  });
  router.put('/:id', (req, res) => {
    const id = String(req.params.id);
    const input = saveInput.safeParse(req.body);
    const project = input.success ? readProject(input.data.source, upstreamPilot) : null;
    if (!ENTITY_ID_PATTERN.test(id) || !input.success || !project) {
      return res.status(400).json({ error: 'تحقّق من بنية مسودة الجرافيك وحجمها. الحد الأقصى 1 ميغابايت.' });
    }
    const result = persist(req.auth!, id, input.data.revision, { ...project, source: input.data.source });
    return 'draft' in result ? res.json(summary(result.draft)) : res.status(result.status).json({ error: result.error });
  });
  router.get('/:id/certification-candidates', (req, res) => {
    const owner = req.auth!.user.id;
    const id = String(req.params.id);
    if (!parseDrafts(db.getMeta(ownerKey(owner))).some(draft => draft.id === id && ownsDraft(req.auth!.user, draft))) {
      return res.status(404).json({ error: missing });
    }
    const items = parseCandidates(db.getMeta(candidateKey(owner)))
      .filter(candidate => candidate.draftId === id && (!candidate.scope || sameGraphicsScope(req.auth!.user, candidate.scope))).map(candidateSummary);
    return res.json({ items });
  });

  // Freeze persisted bytes under the same lock used by draft saves. HTTP callers
  // may request staging, but cannot provide source bytes, mark success or approve.
  router.post('/:id/certification-candidates', async (req, res) => {
    const owner = req.auth!.user.id;
    const id = String(req.params.id);
    const parsed = candidateInput.safeParse(req.body);
    if (!ENTITY_ID_PATTERN.test(id) || !parsed.success) {
      return res.status(400).json({ error: 'حدّد رقم المراجعة المحفوظة فقط.' });
    }
    const workerReady = workerDirectory && await graphicsWorkerStatus(workerDirectory) === 'ready';
    const result = db.transaction(() => {
      const drafts = parseDrafts(db.lockMeta(ownerKey(owner)));
      const draft = drafts.find(item => item.id === id && ownsDraft(req.auth!.user, item));
      if (draft?.fileType) return { status: 400, error: 'يتطلب التصديق مشروعًا منفردًا محفوظًا لا يتجاوز ١ ميغابايت.' } as const;
      const current = withSource(db, owner, draft);
      if (!current) return { status: 404, error: missing } as const;
      if ((current.folder ?? 'active') !== 'active') return inactive;
      if (current.revision !== parsed.data.revision) {
        return { status: 409, error: 'أعد فتح أحدث مراجعة قبل طلب التصديق.' } as const;
      }
      const author = req.auth!.user;
      const scope = author.stationId && author.departmentId
        ? { stationId: author.stationId, departmentId: author.departmentId } : undefined;
      const document = nativeTemplate(current.source);
      if (!document && (!upstreamPilot || (studioUrl && !workerDirectory))) {
        return { status: 400, error: 'هذا المشروع يحتاج إلى مسار تصديق خارجي معزول.' } as const;
      }
      if (!document && studioUrl) {
        if (!graphicsStudioPolicy(db, studioUrl, workerDirectory, true).certificationEnabled) {
          return { status: 403, error: 'التصديق الخارجي معطّل في إعدادات الاستوديو.' } as const;
        }
        if (!workerReady) return { status: 503, error: 'خدمة الفحص المعزولة غير متصلة. أعد المحاولة عند عودتها.' } as const;
      }
      if ((document || workerDirectory) && !approvedIndexScope(req.auth!)) {
        return { status: 403, error: 'يتطلب طلب التصديق محطة وقسمًا مخوّلين.' } as const;
      }
      if (document && !nativeFields(document)) {
        return { status: 400, error: 'أضف طبقة صالحة وراجع أسماء الحقول والصور. يدعم التصديق حتى 16 حقلًا، ويلزم تضمين صورة PNG بدل ربطها بمعرّف وسائط فقط.' } as const;
      }
      const key = candidateKey(owner);
      const existing = parseCandidates(db.lockMeta(key, '[]'));
      const prior = existing.find(candidate => candidate.draftId === id && candidate.revision === current.revision);
      if (prior) {
        if ((document || workerDirectory) && (!prior.scope || !sameGraphicsScope(author, prior.scope))) {
          return { status: 409, error: 'تغيّر نطاق العمل. احفظ نسخة جديدة في القسم الحالي.' } as const;
        }
        if (prior.state === 'certification_failed') {
          prior.state = 'pending_certification';
          db.setMeta(key, JSON.stringify(existing));
        }
        return { status: 200, candidate: prior, native: !!document } as const;
      }
      if (existing.length >= 2048) return { status: 409, error: 'بلغت مساحة تخزين مراجعات الجرافيك حدّها.' } as const;
      if (!current.sha256 && !storeDraft(db, owner, drafts, existing, { ...current, scope: draftScope(author) })) return quotaExceeded;
      const candidate: Candidate = {
        id: randomUUID(), draftId: id, revision: current.revision, state: 'pending_certification',
        scope, sourceScope: current.scope ?? draftScope(author), category: current.category, name: current.name, submittedAt: new Date().toISOString(),
        sha256: createHash('sha256').update(current.source, 'utf8').digest('hex'),
      };
      db.setMeta(key, JSON.stringify([candidate, ...existing]));
      return { status: 201, candidate, native: !!document } as const;
    });
    if (!('candidate' in result)) return res.status(result.status).json({ error: result.error });
    let candidate = result.candidate;
    if ((result.native || workerDirectory) && (candidate.state === 'pending_certification' || candidate.state === 'certifying')) {
      if (result.native) await processFrozenRevision(db, owner, candidate.id, certifyNativeTemplate);
      else if (workerDirectory) await runPendingGraphicsCertification(db, owner, candidate.id, graphicsWorkerBuild, graphicsWorkerQueue(workerDirectory));
      const updated = parseCandidates(db.getMeta(candidateKey(owner))).find(item => item.id === candidate.id);
      if (!updated) return res.sendStatus(409);
      candidate = updated;
    }
    return res.status(result.status).json(candidateSummary(candidate));
  });
  return router;
}
