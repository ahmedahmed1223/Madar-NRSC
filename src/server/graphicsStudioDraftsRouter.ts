import { createHash, randomUUID } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../shared/assignedWork';
import { ENTITY_ID_PATTERN } from '../shared/collections';
import { requireAuth, requirePermission } from './auth';
import type { NewsroomDatabase } from './db';
import { discardUncommittedGraphicsArtifact, readGraphicsCertificationArtifact, storeGraphicsCertificationArtifact } from './graphicsCertificationArtifacts';
import { certifyFrozenGraphicsCandidate } from './graphicsCertificationTransfer';
import { requireModule } from './moduleAccess';

const maxSourceBytes = 1024 * 1024;
const maxStoredBytes = 4 * 1024 * 1024;
const maxDrafts = 12;
const ownerKey = (ownerId: string) => 'graphicsStudio.drafts.owner:' + ownerId;
const saveInput = z.strictObject({
  revision: z.number().int().min(0).max(Number.MAX_SAFE_INTEGER - 1),
  source: z.string().min(1).max(maxSourceBytes),
});
const projectEnvelope = z.object({
  id: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(160),
  mainCompositionId: z.string().min(1).max(128),
  compositions: z.array(z.object({ id: z.string().min(1).max(128) })).min(1).max(128),
});
type Draft = { id: string; revision: number; state: 'draft'; name: string; updatedAt: string; source: string };
const parseDrafts = (stored: string | null): Draft[] => stored === null ? [] : JSON.parse(stored);
const summary = ({ source: _source, ...metadata }: Draft) => metadata;
type Candidate = {
  id: string; draftId: string; revision: number;
  state: 'pending_certification' | 'certifying' | 'verified_evidence' | 'certification_failed';
  lease?: { id: string; expiresAt: number };
  artifactRef?: string;
  evidence?: Awaited<ReturnType<typeof certifyFrozenGraphicsCandidate>>['evidence'];
  name: string; submittedAt: string; sha256: string; source: string;
};
const candidateKey = (ownerId: string) => 'graphicsStudio.candidates.owner:' + ownerId;
const candidateInput = z.strictObject({ revision: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER) });
const parseCandidates = (stored: string | null): Candidate[] => stored === null ? [] : JSON.parse(stored);
const candidateSummary = ({ source: _source, lease: _lease, evidence: _evidence, artifactRef: _artifactRef, ...metadata }: Candidate) => metadata;
const leaseMs = 150_000;

// Internal only. Not a boot-time worker, and no renderer or worker-result HTTP
// endpoint is registered. Neither the evidence nor artifact grants approval.
export async function runPendingGraphicsCertification(
  db: NewsroomDatabase, owner: string, id: string, pinnedBuild: string,
  runIsolated: Parameters<typeof certifyFrozenGraphicsCandidate>[3],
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
    return { item, lease };
  });
  if (!claimed) return { status: 'not_claimed' } as const;

  const { item, lease } = claimed;
  let evidence: Candidate['evidence'];
  try {
    const verified = await certifyFrozenGraphicsCandidate(item, lease.id, pinnedBuild, runIsolated);
    await storeGraphicsCertificationArtifact(db.dataDir, lease.id, verified.packageBytes);
    evidence = verified.evidence;
  } catch {
    // Do not return or persist upstream diagnostics; they may include user input.
    evidence = undefined;
  }
  const outcome = db.transaction(() => {
    const entries = parseCandidates(db.lockMeta(key));
    const index = entries.findIndex(candidate => candidate.id === item.id &&
      candidate.state === 'certifying' && candidate.lease?.id === lease.id &&
      candidate.lease.expiresAt > Date.now());
    if (index < 0) return { status: 'lease_lost' } as const;
    const state = evidence ? 'verified_evidence' : 'certification_failed';
    const { lease: _lease, ...stored } = entries[index];
    entries[index] = { ...stored, state, evidence, artifactRef: evidence ? lease.id : undefined };
    db.setMeta(key, JSON.stringify(entries));
    return { status: state };
  });
  if (outcome.status === 'lease_lost' && evidence) {
    await discardUncommittedGraphicsArtifact(db.dataDir, lease.id);
  }
  return outcome;
}

export async function readVerifiedGraphicsArtifact(db: NewsroomDatabase, owner: string, id: string) {
  const verified = parseCandidates(db.getMeta(candidateKey(owner))).find(item =>
    item.id === id && item.state === 'verified_evidence');
  if (!verified?.artifactRef || !verified.evidence) return null;
  const { packageSize, packageSha256 } = verified.evidence;
  return {
    evidence: verified.evidence,
    bytes: await readGraphicsCertificationArtifact(db.dataDir, verified.artifactRef, packageSize, packageSha256),
  };
}


const missing = 'مسودة الجرافيك غير موجودة.';

// The server stores editable Studio JSON as inert text in an owner-scoped draft.
// This is not a renderer, file server, export validator, or shared approval registry.
function readProjectName(source: string): string | null {
  if (Buffer.byteLength(source, 'utf8') > maxSourceBytes) return null;
  try {
    const result = projectEnvelope.safeParse(JSON.parse(source));
    if (!result.success) return null;
    const { mainCompositionId, compositions, name } = result.data;
    const ids = new Set(compositions.map(({ id }) => id));
    return ids.size === compositions.length && ids.has(mainCompositionId) ? name : null;
  } catch { return null; }
}

export function graphicsStudioDraftsRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use((_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });
  router.use(requireAuth, requirePermission('media.view'), requirePermission('media.upload'), requireModule('media'));
  router.use((req, res, next) => {
    if (assignedWorkOnly(req.auth!.can)) {
      res.status(403).json({ error: 'صلاحيات حسابك لا تتيح مسودات استوديو الجرافيك.' });
      return;
    }
    next();
  });

  router.get('/', (req, res) => {
    res.json({ items: parseDrafts(db.getMeta(ownerKey(req.auth!.user.id))).map(summary) });
  });
  router.get('/:id', (req, res) => {
    const draft = parseDrafts(db.getMeta(ownerKey(req.auth!.user.id))).find(item => item.id === req.params.id);
    return draft ? res.json(draft) : res.status(404).json({ error: missing });
  });
  router.put('/:id', (req, res) => {
    const id = String(req.params.id);
    const input = saveInput.safeParse(req.body);
    const name = input.success ? readProjectName(input.data.source) : null;
    if (!ENTITY_ID_PATTERN.test(id) || !input.success || name === null) {
      return res.status(400).json({ error: 'أرسل مسودة OGraf Studio مفردة وصالحة، بحجم لا يتجاوز 1 ميغابايت.' });
    }
    const { source, revision } = input.data;
    const key = ownerKey(req.auth!.user.id);
    const result = db.transaction(() => {
      const existing = parseDrafts(db.lockMeta(key, '[]'));
      const current = existing.find(item => item.id === id);
      if (!current && revision !== 0) return { status: 404, error: missing } as const;
      if (current && revision !== current.revision) {
        return { status: 409, error: 'حُفظت مراجعة أحدث. أعد فتح المسودة قبل الحفظ.' } as const;
      }
      if (!current && existing.length >= maxDrafts) {
        return { status: 409, error: 'بلغت الحد المؤقت لعدد مسودات الجرافيك.' } as const;
      }
      const saved: Draft = { id, revision: revision + 1, state: 'draft', name, updatedAt: new Date().toISOString(), source };
      const stored = JSON.stringify([saved, ...existing.filter(item => item.id !== id)]);
      if (Buffer.byteLength(stored, 'utf8') > maxStoredBytes) {
        return { status: 409, error: 'بلغت مساحة التخزين المؤقت لمسودات الجرافيك.' } as const;
      }
      db.setMeta(key, stored);
      return { status: 200, draft: saved } as const;
    });
    return 'draft' in result ? res.json(summary(result.draft)) : res.status(result.status).json({ error: result.error });
  });
  router.get('/:id/certification-candidates', (req, res) => {
    const owner = req.auth!.user.id;
    const id = String(req.params.id);
    if (!parseDrafts(db.getMeta(ownerKey(owner))).some(draft => draft.id === id)) {
      return res.status(404).json({ error: missing });
    }
    const items = parseCandidates(db.getMeta(candidateKey(owner)))
      .filter(candidate => candidate.draftId === id).map(candidateSummary);
    return res.json({ items });
  });

  // Freeze persisted bytes under the same lock used by draft saves. HTTP callers
  // may request staging, but cannot provide source bytes, mark success or approve.
  router.post('/:id/certification-candidates', (req, res) => {
    const owner = req.auth!.user.id;
    const id = String(req.params.id);
    const parsed = candidateInput.safeParse(req.body);
    if (!ENTITY_ID_PATTERN.test(id) || !parsed.success) {
      return res.status(400).json({ error: 'حدّد رقم المراجعة المحفوظة فقط.' });
    }
    const result = db.transaction(() => {
      const current = parseDrafts(db.lockMeta(ownerKey(owner))).find(item => item.id === id);
      if (!current) return { status: 404, error: missing } as const;
      if (current.revision !== parsed.data.revision) {
        return { status: 409, error: 'أعد فتح أحدث مراجعة قبل طلب التصديق.' } as const;
      }
      const key = candidateKey(owner);
      const existing = parseCandidates(db.lockMeta(key, '[]'));
      const prior = existing.find(candidate => candidate.draftId === id && candidate.revision === current.revision);
      if (prior) return { status: 200, candidate: prior } as const;
      const candidate: Candidate = {
        id: randomUUID(), draftId: id, revision: current.revision, state: 'pending_certification',
        name: current.name, submittedAt: new Date().toISOString(), source: current.source,
        sha256: createHash('sha256').update(current.source, 'utf8').digest('hex'),
      };
      const stored = JSON.stringify([candidate, ...existing]);
      if (existing.length >= maxDrafts || Buffer.byteLength(stored, 'utf8') > maxStoredBytes) {
        return { status: 409, error: 'بلغت المساحة المؤقتة للمواد المنتظرة للتصديق.' } as const;
      }
      db.setMeta(key, stored);
      return { status: 201, candidate } as const;
    });
    return 'candidate' in result
      ? res.status(result.status).json(candidateSummary(result.candidate))
      : res.status(result.status).json({ error: result.error });
  });
  return router;
}
