import { createHash } from 'node:crypto';
import { Router } from 'express';
import { z } from 'zod';
import {
  addAiWorkspaceProjectReferenceSchema, aiWorkspaceProjectReferenceCandidateSchema,
  aiWorkspaceProjectReferenceCandidatesQuery, aiWorkspaceReferenceId,
  aiWorkspaceProjectReferenceLimit, aiWorkspaceProjectReferenceStateSchema,
  aiWorkspaceProjectReferencesViewSchema, aiWorkspaceReferenceCollection,
  updateAiWorkspaceProjectReferenceSchema, type AiWorkspaceProjectReference,
  type AiWorkspaceProjectReferenceCandidate, type AiWorkspaceProjectReferenceState,
} from '../../shared/aiWorkspaceProjectReferences';
import { matchesSearch } from '../../shared/arabicSearch';
import { ENTITY_ID_PATTERN, type CollectionName, type EntityRow } from '../../shared/collections';
import { currentBusinessActor, requireAuth } from '../auth';
import { recordAuditEntry } from '../businessAudit';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { canRead } from '../policy';
import { workspaceProjectAccess } from './projects';

const MAX_SCAN = 1500;
const empty = (): AiWorkspaceProjectReferenceState => ({ version: 0, items: [] });
const stateKey = (projectId: string) => `aiWorkspace:project-references:${projectId}`;
const refId = (projectId: string, collection: string, targetId: string) => 'ai-reference-' + createHash('sha256')
  .update(projectId).update('\0').update(collection).update('\0').update(targetId).digest('hex');
const clean = (value: unknown, max = 240) => typeof value === 'string'
  ? value.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max) : '';
const pathFor = (collection: z.infer<typeof aiWorkspaceReferenceCollection>, id: string) => {
  const screen = collection === 'productionCards' ? 'cards' : collection;
  return `/${screen}/${encodeURIComponent(id)}`;
};

function readState(value: string | null): AiWorkspaceProjectReferenceState {
  if (value === null) return empty();
  try {
    const parsed = aiWorkspaceProjectReferenceStateSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Refuse corrupt metadata without exposing its contents. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من مراجع المشروع المحفوظة.');
}

function targetRow(db: NewsroomDatabase, collection: CollectionName, id: string): EntityRow | null {
  if (!ENTITY_ID_PATTERN.test(id) || id === '.' || id === '..') return null;
  const row = db.getRow(collection, id);
  return row && !row.deleted && !row.d?.deletedAt ? row : null;
}

function targetReadable(db: NewsroomDatabase, actor: ReturnType<typeof currentBusinessActor> & {}, collection: CollectionName, row: EntityRow | null) {
  if (!row) return false;
  const lookup = (kind: CollectionName, id: string) => db.getRow(kind, id)?.d;
  return canRead(actor, collection, row.d, lookup);
}

function titleFor(collection: z.infer<typeof aiWorkspaceReferenceCollection>, d: Record<string, unknown>) {
  if (collection === 'media') return clean(d.title || d.name || d.originalName || d.fileName);
  if (collection === 'productionCards') return clean(d.title || d.headline || d.subject);
  return clean(d.title || d.headline || d.name);
}

function resolveView(db: NewsroomDatabase, actor: NonNullable<ReturnType<typeof currentBusinessActor>>, state: AiWorkspaceProjectReferenceState) {
  const items = state.items.map(item => {
    const row = targetRow(db, item.collection, item.targetId);
    if (!targetReadable(db, actor, item.collection, row)) return {
      id: item.id, collection: item.collection, note: item.note, addedAt: item.addedAt, available: false,
    };
    const title = titleFor(item.collection, row!.d);
    if (!title) return { id: item.id, collection: item.collection, note: item.note, addedAt: item.addedAt, available: false };
    return { id: item.id, collection: item.collection, note: item.note, addedAt: item.addedAt,
      available: true, title, path: pathFor(item.collection, item.targetId) };
  });
  return aiWorkspaceProjectReferencesViewSchema.parse({ version: state.version, items });
}

function candidateRows(db: NewsroomDatabase, actor: NonNullable<ReturnType<typeof currentBusinessActor>>,
  collection: z.infer<typeof aiWorkspaceReferenceCollection>, query: string): AiWorkspaceProjectReferenceCandidate[] {
  const rows = db.listCollection(collection, { limit: MAX_SCAN + 1 }).slice(0, MAX_SCAN);
  const lookup = (kind: CollectionName, id: string) => db.getRow(kind, id)?.d;
  return rows.flatMap(row => {
    if (!targetReadable(db, actor, collection, row) || !matchesSearch(query, row.d?.title, row.d?.headline, row.d?.name, row.d?.summary)) return [];
    const title = titleFor(collection, row.d);
    if (!title) return [];
    return [aiWorkspaceProjectReferenceCandidateSchema.parse({ collection, targetId: row.id, title,
      path: pathFor(collection, row.id), version: row.v })];
  });
}

function projectActor(db: NewsroomDatabase, req: Parameters<typeof workspaceProjectAccess>[1], projectId: string, write: boolean) {
  const access = workspaceProjectAccess(db, req, projectId, write);
  const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, write);
  if (!actor || actor.user.id !== access.actor.user.id) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة.');
  return actor;
}

/** Local-only reference metadata. Source records are resolved through current ACLs on every read/write. */
export function aiWorkspaceProjectReferencesRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  router.get('/projects/:id/references', (req, res) => {
    const projectId = z.string().regex(/^ai-project-[a-f0-9]{64}$/).safeParse(req.params.id);
    if (!projectId.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    const data = db.transaction(() => {
      const actor = projectActor(db, req, projectId.data, false);
      return resolveView(db, actor, readState(db.getMeta(stateKey(projectId.data))));
    });
    res.json({ data });
  });

  router.get('/projects/:id/reference-candidates', (req, res) => {
    const projectId = z.string().regex(/^ai-project-[a-f0-9]{64}$/).safeParse(req.params.id);
    const query = aiWorkspaceProjectReferenceCandidatesQuery.safeParse(req.query);
    if (!projectId.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!query.success) throw new BusinessWriteError(400, 'خيارات البحث عن المراجع غير صالحة.');
    const data = db.transaction(() => {
      const actor = projectActor(db, req, projectId.data, false);
      const collections = query.data.collection ? [query.data.collection] : ['news', 'stories', 'tasks', 'productionCards', 'media'] as const;
      const candidates = collections.flatMap(collection => candidateRows(db, actor, collection, query.data.q));
      return candidates.sort((a, b) => a.title.localeCompare(b.title, 'ar') || a.collection.localeCompare(b.collection))
        .slice(0, query.data.limit);
    });
    res.json({ data });
  });

  router.post('/projects/:id/references', (req, res) => {
    const projectId = z.string().regex(/^ai-project-[a-f0-9]{64}$/).safeParse(req.params.id);
    const input = addAiWorkspaceProjectReferenceSchema.safeParse(req.body);
    if (!projectId.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات المرجع غير صالحة.');
    const data = db.transaction(() => {
      const actor = projectActor(db, req, projectId.data, true);
      const row = targetRow(db, input.data.collection, input.data.targetId);
      if (!targetReadable(db, actor, input.data.collection, row) || !titleFor(input.data.collection, row!.d)) {
        throw new BusinessWriteError(404, 'السجل غير متاح ضمن صلاحياتك الحالية.');
      }
      const key = stateKey(projectId.data);
      const state = readState(db.lockMeta(key, JSON.stringify(empty())));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت مراجع المشروع. حدّث القائمة قبل الإضافة.');
      const id = refId(projectId.data, input.data.collection, input.data.targetId);
      if (state.items.some(item => item.id === id)) return resolveView(db, actor, state);
      if (state.items.length >= aiWorkspaceProjectReferenceLimit) throw new BusinessWriteError(409, 'بلغ المشروع الحد الأقصى للمراجع.');
      const entry: AiWorkspaceProjectReference = { id, collection: input.data.collection, targetId: input.data.targetId,
        note: input.data.note, addedAt: new Date().toISOString(), addedBy: actor.user.id };
      const next = { version: state.version + 1, items: [...state.items, entry] };
      db.setMeta(key, JSON.stringify(aiWorkspaceProjectReferenceStateSchema.parse(next)));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_REFERENCE_ADDED', 'AI_WORKSPACE_PROJECT', projectId.data,
        `إضافة مرجع من ${input.data.collection}`, req.ip);
      return resolveView(db, actor, next);
    });
    res.status(201).json({ data });
  });

  router.patch('/projects/:id/references/:referenceId', (req, res) => {
    const projectId = z.string().regex(/^ai-project-[a-f0-9]{64}$/).safeParse(req.params.id);
    const referenceId = aiWorkspaceReferenceId.safeParse(req.params.referenceId);
    const input = updateAiWorkspaceProjectReferenceSchema.safeParse(req.body);
    if (!projectId.success || !referenceId.success) throw new BusinessWriteError(404, 'المرجع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'ملاحظة المرجع غير صالحة.');
    const data = db.transaction(() => {
      const actor = projectActor(db, req, projectId.data, true);
      const key = stateKey(projectId.data);
      const state = readState(db.lockMeta(key));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت مراجع المشروع. حدّث القائمة قبل الحفظ.');
      const index = state.items.findIndex(item => item.id === referenceId.data);
      if (index < 0) throw new BusinessWriteError(404, 'المرجع غير متاح.');
      const current = state.items[index];
      const row = targetRow(db, current.collection, current.targetId);
      if (!targetReadable(db, actor, current.collection, row)) throw new BusinessWriteError(404, 'السجل غير متاح ضمن صلاحياتك الحالية.');
      const items = state.items.slice();
      items[index] = { ...current, note: input.data.note };
      const next = { version: state.version + 1, items };
      db.setMeta(key, JSON.stringify(aiWorkspaceProjectReferenceStateSchema.parse(next)));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_REFERENCE_UPDATED', 'AI_WORKSPACE_PROJECT', projectId.data, 'INFO', 'تحديث ملاحظة مرجع المشروع', req.ip);
      return resolveView(db, actor, next);
    });
    res.json({ data });
  });

  router.delete('/projects/:id/references/:referenceId', (req, res) => {
    const projectId = z.string().regex(/^ai-project-[a-f0-9]{64}$/).safeParse(req.params.id);
    const referenceId = aiWorkspaceReferenceId.safeParse(req.params.referenceId);
    const version = z.coerce.number().int().min(0).safeParse(req.body?.version);
    if (!projectId.success || !referenceId.success) throw new BusinessWriteError(404, 'المرجع غير متاح.');
    if (!version.success) throw new BusinessWriteError(400, 'نسخة المراجع غير صالحة.');
    const data = db.transaction(() => {
      const actor = projectActor(db, req, projectId.data, true);
      const key = stateKey(projectId.data);
      const state = readState(db.lockMeta(key));
      if (state.version !== version.data) throw new BusinessWriteError(409, 'تغيّرت مراجع المشروع. حدّث القائمة قبل الحذف.');
      const item = state.items.find(reference => reference.id === referenceId.data);
      if (!item) throw new BusinessWriteError(404, 'المرجع غير متاح.');
      const row = targetRow(db, item.collection, item.targetId);
      if (!targetReadable(db, actor, item.collection, row)) throw new BusinessWriteError(404, 'السجل غير متاح ضمن صلاحياتك الحالية.');
      const next = { version: state.version + 1, items: state.items.filter(reference => reference.id !== item.id) };
      db.setMeta(key, JSON.stringify(aiWorkspaceProjectReferenceStateSchema.parse(next)));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_REFERENCE_REMOVED', 'AI_WORKSPACE_PROJECT', projectId.data, 'INFO', `حذف مرجع من ${item.collection}`, req.ip);
      return resolveView(db, actor, next);
    });
    res.json({ data });
  });

  return router;
}
