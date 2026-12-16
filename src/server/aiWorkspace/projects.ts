import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  aiWorkspaceProjectId, aiWorkspaceProjectInstructionHistoryLimit, aiWorkspaceProjectInstructionLimit,
  aiWorkspaceProjectInstructionStateSchema, aiWorkspaceProjectLimit,
  aiWorkspaceProjectSchema, createAiWorkspaceProjectSchema,
  aiWorkspaceProjectInstructionsSchema, previewAiWorkspaceProjectInstructionsSchema, updateAiWorkspaceProjectMembersSchema,
  updateAiWorkspaceProjectSchema, type AiWorkspaceProject, type AiWorkspaceProjectInstructionVersion,
} from '../../shared/aiWorkspaceProjects';
import { matchesSearch } from '../../shared/arabicSearch';
import { buildAuthContext, currentBusinessActor, requireAuth, type AuthContext } from '../auth';
import { recordAuditEntry } from '../businessAudit';
import { coverageRecordAccess } from '../coverageAccess';
import type { NewsroomDatabase } from '../db';
import { moduleAllowed } from '../moduleAccess';
import { BusinessWriteError } from '../postgres/businessCommands';
import { episodeProgrammeAiAccess } from '../episodeResearch';
import { canOpenScreen } from '../../shared/screens';
import { findUserRole } from '../../shared/rbac';
import { stationsOf } from '../../shared/stations';
import { stationBindingVisible } from '../policy';
import type { User } from '../../types';

const projectQuery = z.strictObject({ q: z.string().trim().max(100).optional(), scope: z.enum(['PERSONAL', 'SHARED']).optional() });
const storedProjectSchema = z.strictObject({
  project: aiWorkspaceProjectSchema,
  requestFingerprint: z.string().regex(/^[a-f0-9]{64}$/),
});
type StoredProject = z.infer<typeof storedProjectSchema>;
type ProjectIndex = string[];
type StoredInstructions = z.infer<typeof aiWorkspaceProjectInstructionStateSchema>;
const indexLimit = 100;

const projectKey = (id: string) => `aiWorkspace:project:${id}`;
const projectIndexKey = (userId: string) => 'aiWorkspace:project-index:' + createHash('sha256').update(userId).digest('hex');
const instructionKey = (id: string) => `aiWorkspace:project-instructions:${id}`;
const instructionsEmpty = (): StoredInstructions => ({ version: 0, versions: [] });

function parseStoredProject(value: string | null): StoredProject | undefined {
  if (value === null) return;
  try {
    const parsed = storedProjectSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Corrupt project data is refused without exposing its contents. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من بيانات المشروع المحفوظة.');
}

function parseProjectIndex(value: string | null): ProjectIndex {
  if (value === null) return [];
  try {
    const data: unknown = JSON.parse(value);
    if (Array.isArray(data) && data.every(item => aiWorkspaceProjectId.safeParse(item).success) && new Set(data).size === data.length) return data;
  } catch { /* Damaged index is not rebuilt from an unbounded scan. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من فهرس المشاريع المحفوظ.');
}

function parseStoredInstructions(value: string | null): StoredInstructions {
  if (value === null) return instructionsEmpty();
  try {
    const parsed = aiWorkspaceProjectInstructionStateSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Corrupt instruction text is refused without exposing it. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من تعليمات المشروع المحفوظة.');
}

function currentActor(db: NewsroomDatabase, req: Request, write: boolean, stationId?: string): AuthContext {
  const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, write);
  if (!actor) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  const scopeStation = stationId ?? actor.user.stationId ?? undefined;
  const allowed = write
    ? actor.moduleAllowsNewWork?.('aiWorkspace', scopeStation) === true
    : actor.moduleAllowed?.('aiWorkspace', scopeStation) === true;
  if (!allowed) throw new BusinessWriteError(403, 'مساحة الذكاء الاصطناعي غير متاحة لهذا الحساب أو النطاق.');
  return actor;
}

function contextFor(db: NewsroomDatabase, actor: AuthContext, programId?: string, episodeId?: string) {
  if (!programId && !episodeId) return { programId: undefined, episodeId: undefined, stationId: actor.user.stationId || undefined };
  const role = findUserRole(actor.user, actor.roles);
  if (!canOpenScreen('programmes-preparation', role, actor.can, actor.user.role === 'SUPER_ADMIN')) {
    throw new BusinessWriteError(404, 'مرجع البرنامج أو الحلقة غير متاح.');
  }
  if (episodeId) {
    const access = episodeProgrammeAiAccess(db, actor, episodeId);
    if (!access) throw new BusinessWriteError(404, 'مرجع البرنامج أو الحلقة غير متاح.');
    if (programId && access.program?.id !== programId) throw new BusinessWriteError(400, 'الحلقة لا تتبع البرنامج المحدد.');
    return { programId: access.program?.id, episodeId, stationId: access.station || undefined };
  }
  const access = coverageRecordAccess(db, actor);
  const program = db.getRow('programs', programId!);
  if (!access.canRead('programs', program)) throw new BusinessWriteError(404, 'مرجع البرنامج أو الحلقة غير متاح.');
  const stationId = program.d.stationId || program.d.ownerStationId || undefined;
  if (!stationBindingVisible(actor, stationId, access.settings) || !moduleAllowed(actor, 'programmeAi', stationId)) {
    throw new BusinessWriteError(404, 'مرجع البرنامج أو الحلقة غير متاح.');
  }
  return { programId: program.id, episodeId: undefined, stationId };
}

function validateParentProject(db: NewsroomDatabase, req: Request, childProgramId: string | undefined, childEpisodeId: string | undefined, parentId: string) {
  if (!childEpisodeId || !childProgramId) throw new BusinessWriteError(400, 'يرتبط مشروع البرنامج بمشروع حلقة محدد فقط.');
  const parent = workspaceProjectAccess(db, req, parentId, false).project;
  if (parent.episodeId || !parent.programId || parent.programId !== childProgramId) {
    throw new BusinessWriteError(400, 'يجب اختيار مشروع برنامج مقروء من البرنامج نفسه.');
  }
  return parent;
}

function memberRole(project: AiWorkspaceProject, userId: string) {
  return project.ownerId === userId ? 'OWNER' : project.members.find(member => member.userId === userId)?.role;
}

function assertProjectReadable(db: NewsroomDatabase, actor: AuthContext, project: AiWorkspaceProject) {
  const role = memberRole(project, actor.user.id);
  if (!role) throw new BusinessWriteError(404, 'المشروع غير متاح.');
  if (project.scope === 'PERSONAL' && project.ownerId !== actor.user.id) throw new BusinessWriteError(404, 'المشروع غير متاح.');
  if (project.scope === 'SHARED' && (!project.stationId || actor.user.stationId !== project.stationId)) {
    throw new BusinessWriteError(404, 'المشروع غير متاح ضمن نطاق محطتك.');
  }
  if (project.scope === 'SHARED' && !stationsOf(db.getRow('settings', 'singleton')?.d).some(station => station.id === project.stationId)) {
    throw new BusinessWriteError(404, 'محطة المشروع غير متاحة.');
  }
  if (!actor.moduleAllowed?.('aiWorkspace', project.scope === 'SHARED' ? project.stationId : actor.user.stationId || undefined)) {
    throw new BusinessWriteError(404, 'المشروع غير متاح.');
  }
  contextFor(db, actor, project.programId, project.episodeId);
  return role;
}

function editable(role: string) {
  if (role === 'VIEWER') throw new BusinessWriteError(403, 'صلاحية هذا المشروع للقراءة فقط.');
}

function projectAt(db: NewsroomDatabase, req: Request, id: string, write: boolean) {
  const actor = currentActor(db, req, write);
  return projectForActor(db, actor, id, write);
}

export function projectForActor(db: NewsroomDatabase, actor: AuthContext, id: string, write: boolean) {
  const stored = parseStoredProject(write ? db.lockMeta(projectKey(id)) : db.getMeta(projectKey(id)));
  if (!stored) throw new BusinessWriteError(404, 'المشروع غير متاح.');
  const role = assertProjectReadable(db, actor, stored.project);
  if (write && actor.moduleAllowsNewWork?.('aiWorkspace', stored.project.scope === 'SHARED'
    ? stored.project.stationId : actor.user.stationId || undefined) !== true) {
    throw new BusinessWriteError(403, 'إنشاء التغييرات غير متاح لهذا الحساب أو نطاق المحطة.');
  }
  return { actor, role, stored };
}

/** Resolve a project through the current authenticated actor for sibling AI workspace routes. */
export function workspaceProjectAccess(db: NewsroomDatabase, req: Request, projectId: string, write = false) {
  const id = aiWorkspaceProjectId.safeParse(projectId);
  if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
  const { actor, role, stored } = projectAt(db, req, id.data, write);
  if (write) editable(role);
  return { actor, role, project: stored.project };
}

function userAccount(db: NewsroomDatabase, userId: string): User | undefined {
  const row = db.getRow('users', userId);
  const user = row?.d as User | undefined;
  return user && user.isActive !== false && !user.deletedAt && !db.getCredentials(user.id)?.mustChangePassword ? user : undefined;
}

function memberCanJoin(db: NewsroomDatabase, user: User, project: AiWorkspaceProject) {
  if (!project.stationId || user.stationId !== project.stationId) return false;
  // Build the authorization context from the current stored account, never request-supplied roles.
  const actor = buildAuthContext(db, user, 'ai-workspace-member-check');
  if (actor.moduleAllowed?.('aiWorkspace', project.stationId) !== true) return false;
  try {
    contextFor(db, actor, project.programId, project.episodeId);
    return true;
  } catch { return false; }
}

function updateIndexes(db: NewsroomDatabase, projectId: string, addUsers: string[], removeUsers: string[]) {
  const changes = [...new Set([...addUsers, ...removeUsers])].sort().map(userId => ({ userId, key: projectIndexKey(userId) }));
  const indexes = new Map<string, ProjectIndex>();
  for (const item of changes) indexes.set(item.userId, parseProjectIndex(db.lockMeta(item.key, '[]')));
  for (const userId of addUsers) {
    const index = indexes.get(userId)!;
    if (!index.includes(projectId) && index.length >= indexLimit) throw new BusinessWriteError(409, 'بلغ هذا الحساب الحد الأقصى للمشاريع المتاحة.');
    if (!index.includes(projectId)) index.push(projectId);
  }
  for (const userId of removeUsers) {
    const index = indexes.get(userId)!;
    indexes.set(userId, index.filter(id => id !== projectId));
  }
  for (const [userId, index] of indexes) db.setMeta(projectIndexKey(userId), JSON.stringify(index));
}

function requestFingerprint(input: z.infer<typeof createAiWorkspaceProjectSchema>) {
  return createHash('sha256').update(JSON.stringify(input)).digest('hex');
}

function makeProjectId(userId: string, requestId: string) {
  return 'ai-project-' + createHash('sha256').update(userId).update('\0').update(requestId).digest('hex');
}

export function readWorkspaceProjectInstructions(db: NewsroomDatabase, projectId: string, hold = false) {
  const key = instructionKey(projectId);
  return instructionView(parseStoredInstructions(hold ? db.lockMeta(key, JSON.stringify(instructionsEmpty())) : db.getMeta(key)));
}

/** Resolve optional parent instructions only when the current actor can read both projects. */
export function resolveInheritedWorkspaceProjectInstructions(db: NewsroomDatabase, req: Request, episodeProjectId: string, hold = false) {
  const child = workspaceProjectAccess(db, req, episodeProjectId, false).project;
  const parentId = child.parentProjectId;
  if (!parentId || !child.episodeId || !child.programId) return undefined;
  let parent: AiWorkspaceProject;
  try {
    parent = workspaceProjectAccess(db, req, parentId, false).project;
  } catch (error) {
    if (error instanceof BusinessWriteError && (error.status === 403 || error.status === 404)) return undefined;
    throw error;
  }
  if (parent.episodeId || parent.programId !== child.programId) return undefined;
  const instructions = readWorkspaceProjectInstructions(db, parent.id, hold);
  return { projectId: parent.id, version: instructions.version, text: instructions.text };
}

function instructionView(state: StoredInstructions) {
  const latest = state.versions.at(-1);
  return { version: state.version, text: latest?.text || '', versions: state.versions };
}

/** Server-only project and local-instruction storage; never exposes raw sync mutations or provider calls. */
export function aiWorkspaceProjectsRouter(db: NewsroomDatabase): Router {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  router.get('/projects', (req, res) => {
    const query = projectQuery.safeParse(req.query);
    if (!query.success) throw new BusinessWriteError(400, 'خيارات البحث في المشاريع غير صالحة.');
    const data = db.transaction(() => {
      const actor = currentActor(db, req, false);
      const ids = parseProjectIndex(db.getMeta(projectIndexKey(actor.user.id)));
      return ids.flatMap(id => {
        const stored = parseStoredProject(db.getMeta(projectKey(id)));
        if (!stored) return [];
        try { assertProjectReadable(db, actor, stored.project); } catch { return []; }
        const project = stored.project;
        return (!query.data.scope || project.scope === query.data.scope) &&
          (!query.data.q || matchesSearch(query.data.q, project.title + ' ' + project.description)) ? [project] : [];
      }).sort((left, right) => right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id));
    });
    res.json({ data });
  });

  router.post('/projects', (req, res) => {
    const input = createAiWorkspaceProjectSchema.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'بيانات المشروع غير صالحة.');
    const result = db.transaction(() => {
      const actor = currentActor(db, req, true);
      const context = contextFor(db, actor, input.data.programId, input.data.episodeId);
      if (input.data.parentProjectId) validateParentProject(db, req, context.programId, context.episodeId, input.data.parentProjectId);
      const stationId = context.stationId || actor.user.stationId || undefined;
      if (input.data.scope === 'SHARED' && (!stationId || actor.user.stationId !== stationId ||
        !stationsOf(db.getRow('settings', 'singleton')?.d).some(station => station.id === stationId))) {
        throw new BusinessWriteError(400, 'يتطلب المشروع المشترك محطة محددة للمشاركة ضمنها.');
      }
      const id = makeProjectId(actor.user.id, input.data.requestId);
      const key = projectKey(id);
      const fingerprint = requestFingerprint(input.data);
      const previous = parseStoredProject(db.lockMeta(key));
      if (previous) {
        if (previous.requestFingerprint !== fingerprint) throw new BusinessWriteError(409, 'معرّف الطلب مستخدم لمشروع مختلف.');
        assertProjectReadable(db, actor, previous.project);
        return { status: 200, data: previous.project };
      }
      const ownerIndexKey = projectIndexKey(actor.user.id);
      const ownerIndex = parseProjectIndex(db.lockMeta(ownerIndexKey, '[]'));
      if (ownerIndex.length >= aiWorkspaceProjectLimit) throw new BusinessWriteError(409, 'بلغت الحد الأقصى للمشاريع المتاحة لحسابك.');
      const now = new Date().toISOString();
      const project: AiWorkspaceProject = {
        id, title: input.data.title, description: input.data.description, scope: input.data.scope,
        ownerId: actor.user.id, stationId, programId: context.programId, episodeId: context.episodeId,
        ...(input.data.parentProjectId && { parentProjectId: input.data.parentProjectId }),
        members: [], version: 1, createdAt: now, updatedAt: now,
      };
      const parsedProject = aiWorkspaceProjectSchema.parse(project);
      db.setMeta(key, JSON.stringify({ project: parsedProject, requestFingerprint: fingerprint } satisfies StoredProject));
      ownerIndex.push(id);
      db.setMeta(ownerIndexKey, JSON.stringify(ownerIndex));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_CREATED', 'AI_WORKSPACE_PROJECT', id, 'INFO',
        `إنشاء مشروع مساحة ذكاء اصطناعي ${input.data.scope === 'SHARED' ? 'مشترك' : 'شخصي'}`, req.ip);
      return { status: 201, data: parsedProject };
    });
    res.status(result.status).json({ data: result.data });
  });

  router.get('/projects/:id', (req, res) => {
    const id = aiWorkspaceProjectId.safeParse(req.params.id);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    const data = db.transaction(() => projectAt(db, req, id.data, false).stored.project);
    res.json({ data });
  });

  router.patch('/projects/:id', (req, res) => {
    const id = aiWorkspaceProjectId.safeParse(req.params.id);
    const input = updateAiWorkspaceProjectSchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات تعديل المشروع غير صالحة.');
    const data = db.transaction(() => {
      const { actor, role, stored } = projectAt(db, req, id.data, true);
      editable(role);
      const project = stored.project;
      if (input.data.version !== project.version) throw new BusinessWriteError(409, 'تغيّرت نسخة المشروع. أعد تحميلها قبل الحفظ.');
      const title = input.data.title ?? project.title;
      const description = input.data.description ?? project.description;
      const parentProjectId = input.data.parentProjectId === undefined ? project.parentProjectId : input.data.parentProjectId || undefined;
      if (input.data.parentProjectId && input.data.parentProjectId !== project.parentProjectId) {
        validateParentProject(db, req, project.programId, project.episodeId, input.data.parentProjectId);
      }
      if (title === project.title && description === project.description && parentProjectId === project.parentProjectId) return project;
      const next = aiWorkspaceProjectSchema.parse({ ...project, title, description, parentProjectId, version: project.version + 1, updatedAt: new Date().toISOString() });
      db.setMeta(projectKey(id.data), JSON.stringify({ ...stored, project: next } satisfies StoredProject));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_UPDATED', 'AI_WORKSPACE_PROJECT', id.data, 'INFO', 'تحديث بيانات مشروع مساحة الذكاء الاصطناعي', req.ip);
      return next;
    });
    res.json({ data });
  });

  router.put('/projects/:id/members', (req, res) => {
    const id = aiWorkspaceProjectId.safeParse(req.params.id);
    const input = updateAiWorkspaceProjectMembersSchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'قائمة أعضاء المشروع غير صالحة.');
    const data = db.transaction(() => {
      const { actor, stored } = projectAt(db, req, id.data, true);
      const project = stored.project;
      if (project.ownerId !== actor.user.id) throw new BusinessWriteError(403, 'إدارة أعضاء المشروع للمالك فقط.');
      if (project.scope !== 'SHARED') throw new BusinessWriteError(400, 'حوّل المشروع إلى مشترك قبل إضافة أعضاء.');
      if (input.data.version !== project.version) throw new BusinessWriteError(409, 'تغيّرت نسخة المشروع. أعد تحميلها قبل تعديل الأعضاء.');
      const members = input.data.members.map(member => {
        if (member.userId === project.ownerId) throw new BusinessWriteError(400, 'المالك لا يضاف إلى قائمة الأعضاء.');
        const user = userAccount(db, member.userId);
        if (!user || !memberCanJoin(db, user, project)) throw new BusinessWriteError(400, 'أحد الأعضاء غير نشط أو خارج نطاق المحطة أو لا يملك إتاحة مساحة المشروع.');
        const existing = project.members.find(row => row.userId === member.userId);
        return { userId: member.userId, role: member.role, addedAt: existing?.addedAt || new Date().toISOString() };
      }).sort((left, right) => left.userId.localeCompare(right.userId));
      const oldIds = project.members.map(member => member.userId);
      const newIds = members.map(member => member.userId);
      const added = newIds.filter(userId => !oldIds.includes(userId));
      const removed = oldIds.filter(userId => !newIds.includes(userId));
      updateIndexes(db, id.data, added, removed);
      if (members.length === project.members.length && members.every((member, index) =>
        member.userId === project.members[index]?.userId && member.role === project.members[index]?.role)) return project;
      const next = aiWorkspaceProjectSchema.parse({ ...project, members, version: project.version + 1, updatedAt: new Date().toISOString() });
      db.setMeta(projectKey(id.data), JSON.stringify({ ...stored, project: next } satisfies StoredProject));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_MEMBERS_UPDATED', 'AI_WORKSPACE_PROJECT', id.data, 'INFO',
        `تحديث عضوية مشروع مساحة الذكاء الاصطناعي (${members.length} عضوًا)`, req.ip);
      return next;
    });
    res.json({ data });
  });

  router.get('/projects/:id/instructions', (req, res) => {
    const id = aiWorkspaceProjectId.safeParse(req.params.id);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    const data = db.transaction(() => {
      projectAt(db, req, id.data, false);
      return readWorkspaceProjectInstructions(db, id.data);
    });
    res.json({ data });
  });

  router.put('/projects/:id/instructions', (req, res) => {
    const id = aiWorkspaceProjectId.safeParse(req.params.id);
    const input = aiWorkspaceProjectInstructionsSchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, `نص التعليمات غير صالح (الحد ${aiWorkspaceProjectInstructionLimit} حرفًا).`);
    const data = db.transaction(() => {
      const { actor, role } = projectAt(db, req, id.data, true);
      editable(role);
      const key = instructionKey(id.data);
      const state = parseStoredInstructions(db.lockMeta(key, JSON.stringify(instructionsEmpty())));
      if (state.version !== input.data.version) throw new BusinessWriteError(409, 'تغيّرت نسخة التعليمات. أعد تحميل النسخة الحالية.');
      const latest = state.versions.at(-1);
      if ((latest?.text || '') === input.data.text) return instructionView(state);
      const nextVersion = state.version + 1;
      const entry: AiWorkspaceProjectInstructionVersion = {
        version: nextVersion, text: input.data.text, updatedAt: new Date().toISOString(), updatedBy: actor.user.id,
      };
      const next: StoredInstructions = {
        version: nextVersion,
        versions: [...state.versions, entry].slice(-aiWorkspaceProjectInstructionHistoryLimit),
      };
      db.setMeta(key, JSON.stringify(next));
      recordAuditEntry(db, actor.user, 'AI_WORKSPACE_PROJECT_INSTRUCTIONS_SAVED', 'AI_WORKSPACE_PROJECT', id.data, 'INFO',
        `حفظ إصدار ${nextVersion} من تعليمات المشروع المحلية`, req.ip);
      return instructionView(next);
    });
    res.json({ data });
  });

  router.post('/projects/:id/instructions/preview', (req, res) => {
    const id = aiWorkspaceProjectId.safeParse(req.params.id);
    const input = previewAiWorkspaceProjectInstructionsSchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    if (!input.success) throw new BusinessWriteError(400, 'حدد نصًا أو إصدارًا واحدًا لمعاينة التعليمات.');
    const data = db.transaction(() => {
      projectAt(db, req, id.data, false);
      const state = parseStoredInstructions(db.getMeta(instructionKey(id.data)));
      const text = input.data.text ?? state.versions.find(item => item.version === input.data.version)?.text;
      if (text === undefined) throw new BusinessWriteError(404, 'إصدار التعليمات غير متاح.');
      return { preview: text, characterCount: text.length, version: input.data.version ?? null, persisted: false, sentToProvider: false };
    });
    res.json({ data });
  });

  return router;
}
