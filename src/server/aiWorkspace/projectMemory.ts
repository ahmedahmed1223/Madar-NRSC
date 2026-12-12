import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request } from 'express';
import {
  aiWorkspaceProjectMemoryItemSchema, aiWorkspaceProjectMemoryResponseSchema,
  aiWorkspaceProjectMemoryStateSchema, createAiWorkspaceProjectMemorySchema,
  deleteAiWorkspaceProjectMemorySchema, updateAiWorkspaceProjectMemorySchema,
  type AiWorkspaceProjectMemoryItem, type AiWorkspaceProjectMemoryState,
} from '../../shared/aiWorkspaceProjectMemory';
import { aiWorkspaceProjectId as projectId } from '../../shared/aiWorkspaceProjects';
import { aiWorkspaceSharedMemoryItemId as itemId, aiWorkspaceSharedMemoryLimit as limit } from '../../shared/aiWorkspaceSharedMemory';
import { requireAuth } from '../auth';
import type { NewsroomDatabase } from '../db';
import { recordAuditEntry } from '../businessAudit';
import { BusinessWriteError } from '../postgres/businessCommands';
import { workspaceProjectAccess } from './projects';

const stateKey = (id: string) => 'aiWorkspace:project-memory:' + createHash('sha256').update(id).digest('hex');
const emptyState = (): AiWorkspaceProjectMemoryState => ({ version: 0, items: [] });

function readState(value: string | null): AiWorkspaceProjectMemoryState {
  if (value === null) return emptyState();
  try {
    const parsed = aiWorkspaceProjectMemoryStateSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Damaged memory remains stored and is never returned or overwritten. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من ذاكرة المشروع المحفوظة.');
}

function projectFor(db: NewsroomDatabase, req: Request, id: string, write: boolean) {
  const access = workspaceProjectAccess(db, req, id, write);
  if (!req.auth || access.actor.user.id !== req.auth.user.id) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  return access;
}

function view(db: NewsroomDatabase, req: Request, id: string, hold = false) {
  const { actor, project, role } = projectFor(db, req, id, false);
  const stationId = project.scope === 'SHARED' ? project.stationId : actor.user.stationId || undefined;
  const canEdit = role !== 'VIEWER' && actor.moduleAllowsNewWork?.('aiWorkspace', stationId) === true;
  const state = readState(hold ? db.lockMeta(stateKey(id), JSON.stringify(emptyState())) : db.getMeta(stateKey(id)));
  const current = projectFor(db, req, id, false);
  if (current.project.version !== project.version || current.role !== role) {
    throw new BusinessWriteError(409, 'تغيّرت صلاحية المشروع أثناء القراءة. أعد تحميله.');
  }
  return aiWorkspaceProjectMemoryResponseSchema.parse({ scopes: [{ kind: 'project', label: current.project.title,
    version: state.version, canEdit, items: state.items }] }).scopes[0]!;
}

function normalizedKey(value: string) {
  return value.normalize('NFC').trim().toLowerCase();
}

function idFor(project: string) {
  return 'ai-shared-memory-' + createHash('sha256').update(project).update('\0').update(randomUUID()).digest('hex');
}

/**
 * Runtime-only read for explicit local generation opt-in. Resolve project membership
 * afresh on each call. Parent programme memory is included only for a linked episode
 * whose parent project is independently readable and belongs to the same programme.
 */
export function readWorkspaceProjectMemory(db: NewsroomDatabase, req: Request, id: string, hold = false) {
  const { project } = projectFor(db, req, id, false);
  const sources: { scope: 'project' | 'programme'; projectId: string; label: string; version: number; items: { id: string; key: string; text: string }[] }[] = [];
  const projectVersions = new Map<string, number>([[project.id, project.version]]);
  const readProject = (projectIdValue: string, scope: 'project' | 'programme', label: string) => {
    const state = readState(hold
      ? db.lockMeta(stateKey(projectIdValue), JSON.stringify(emptyState()))
      : db.getMeta(stateKey(projectIdValue)));
    sources.push({ scope, projectId: projectIdValue, label, version: state.version,
      items: state.items.filter(item => item.enabled).map(({ id: item, key, text }) => ({ id: item, key, text })) });
    return state.version;
  };
  const versions: [string, number][] = [[project.id, readProject(project.id, 'project', project.title)]];
  if (project.episodeId && project.programId && project.parentProjectId) {
    try {
      const parent = projectFor(db, req, project.parentProjectId, false).project;
      if (!parent.episodeId && parent.programId === project.programId) {
        projectVersions.set(parent.id, parent.version);
        versions.push([parent.id, readProject(parent.id, 'programme', parent.title)]);
      }
    } catch (error) {
      // Inheritance is optional; losing parent access omits that source without
      // granting access or failing a request whose episode project remains readable.
      if (!(error instanceof BusinessWriteError) || ![403, 404].includes(error.status)) throw error;
    }
  }
  const currentChild = projectFor(db, req, id, false).project;
  if (currentChild.version !== project.version) throw new BusinessWriteError(409, 'تغيّرت صلاحية المشروع أثناء تجهيز الذاكرة. أعد المحاولة.');
  const parentSource = sources.find(source => source.scope === 'programme');
  if (parentSource) {
    try {
      const currentParent = projectFor(db, req, parentSource.projectId, false).project;
      if (currentParent.version !== projectVersions.get(parentSource.projectId)) throw new BusinessWriteError(409, 'تغيّرت صلاحية البرنامج أثناء تجهيز الذاكرة. أعد المحاولة.');
    } catch (error) {
      if (error instanceof BusinessWriteError && [403, 404].includes(error.status)) {
        sources.splice(sources.indexOf(parentSource), 1);
        versions.splice(versions.findIndex(([sourceId]) => sourceId === parentSource.projectId), 1);
      } else throw error;
    }
  }
  const revision = createHash('sha256').update(JSON.stringify(versions)).digest('hex');
  return { revision, sources };
}

/** Local project memory. All reads and writes resolve current project ACL in-transaction. */
export function aiWorkspaceProjectMemoryRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  router.get('/projects/:id/memory', (req, res) => {
    const id = projectId.safeParse(req.params.id);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    const scope = db.transaction(() => view(db, req, id.data));
    res.json({ data: { scopes: [scope] } });
  });

  router.post('/projects/:id/memory', (req, res) => {
    const id = projectId.safeParse(req.params.id);
    const input = createAiWorkspaceProjectMemorySchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات ذاكرة المشروع غير صالحة.');
    const scope = db.transaction(() => {
      const { actor, project } = projectFor(db, req, id.data, true);
      const key = stateKey(project.id);
      const state = readState(db.lockMeta(key, JSON.stringify(emptyState())));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت ذاكرة المشروع. حدّثها قبل الحفظ.');
      if (state.items.length >= limit) throw new BusinessWriteError(409, 'بلغ المشروع الحد الأقصى من ملاحظات الذاكرة.');
      const item: AiWorkspaceProjectMemoryItem = aiWorkspaceProjectMemoryItemSchema.parse({
        id: idFor(project.id), key: input.data.key, text: input.data.text, enabled: true,
        createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), updatedBy: actor.user.id,
      });
      if (state.items.some(existing => normalizedKey(existing.key) === normalizedKey(item.key))) throw new BusinessWriteError(409, 'يوجد عنصر بهذا العنوان في ذاكرة المشروع.');
      const next = aiWorkspaceProjectMemoryStateSchema.parse({ version: state.version + 1, items: [...state.items, item] });
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_MEMORY_ADDED', 'AI_WORKSPACE_MEMORY', project.id, 'INFO',
        `إضافة عنصر إلى ذاكرة مشروع · الإصدار ${next.version}`, req.ip);
      return view(db, req, id.data, true);
    });
    res.status(201).json({ data: scope });
  });

  router.patch('/projects/:id/memory/:itemId', (req, res) => {
    const id = projectId.safeParse(req.params.id);
    const item = itemId.safeParse(req.params.itemId);
    const input = updateAiWorkspaceProjectMemorySchema.safeParse(req.body);
    if (!id.success || !item.success) throw new BusinessWriteError(404, 'عنصر ذاكرة المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات تعديل ذاكرة المشروع غير صالحة.');
    const scope = db.transaction(() => {
      const { actor, project } = projectFor(db, req, id.data, true);
      const key = stateKey(project.id);
      const state = readState(db.lockMeta(key));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت ذاكرة المشروع. حدّثها قبل التعديل.');
      const index = state.items.findIndex(value => value.id === item.data);
      if (index < 0) throw new BusinessWriteError(404, 'عنصر ذاكرة المشروع غير متاح.');
      const old = state.items[index]!;
      const keyValue = input.data.key ?? old.key;
      if (normalizedKey(keyValue) !== normalizedKey(old.key) && state.items.some(value => value.id !== old.id && normalizedKey(value.key) === normalizedKey(keyValue))) {
        throw new BusinessWriteError(409, 'يوجد عنصر بهذا العنوان في ذاكرة المشروع.');
      }
      const changedItem = aiWorkspaceProjectMemoryItemSchema.parse({ ...old, key: keyValue,
        text: input.data.text ?? old.text, enabled: input.data.enabled ?? old.enabled,
        updatedAt: new Date().toISOString(), updatedBy: actor.user.id,
      });
      const items = state.items.slice(); items[index] = changedItem;
      const next = aiWorkspaceProjectMemoryStateSchema.parse({ version: state.version + 1, items });
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_MEMORY_UPDATED', 'AI_WORKSPACE_MEMORY', project.id, 'INFO',
        `تحديث عنصر في ذاكرة مشروع · الإصدار ${next.version}`, req.ip);
      return view(db, req, id.data, true);
    });
    res.json({ data: scope });
  });

  router.delete('/projects/:id/memory/:itemId', (req, res) => {
    const id = projectId.safeParse(req.params.id);
    const item = itemId.safeParse(req.params.itemId);
    const input = deleteAiWorkspaceProjectMemorySchema.safeParse(req.body);
    if (!id.success || !item.success) throw new BusinessWriteError(404, 'عنصر ذاكرة المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'نسخة ذاكرة المشروع غير صالحة.');
    const scope = db.transaction(() => {
      const { actor, project } = projectFor(db, req, id.data, true);
      const key = stateKey(project.id);
      const state = readState(db.lockMeta(key));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت ذاكرة المشروع. حدّثها قبل الحذف.');
      if (!state.items.some(value => value.id === item.data)) throw new BusinessWriteError(404, 'عنصر ذاكرة المشروع غير متاح.');
      const next = aiWorkspaceProjectMemoryStateSchema.parse({ version: state.version + 1, items: state.items.filter(value => value.id !== item.data) });
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_MEMORY_REMOVED', 'AI_WORKSPACE_MEMORY', project.id, 'INFO',
        `حذف عنصر من ذاكرة مشروع · الإصدار ${next.version}`, req.ip);
      return view(db, req, id.data, true);
    });
    res.json({ data: scope });
  });
  return router;
}
