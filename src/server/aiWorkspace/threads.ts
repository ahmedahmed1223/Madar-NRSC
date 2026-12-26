import { createHash } from 'node:crypto';
import { Router, type Request } from 'express';
import { z } from 'zod';
import {
  aiWorkspaceDraftSchema, aiWorkspaceThreadId, aiWorkspaceThreadLimit, aiWorkspaceThreadSchema, aiWorkspaceThreadState, aiWorkspaceThreadTitle,
  isDefaultWorkspaceThreadTitle,
  createAiWorkspaceThreadSchema, forkAiWorkspaceThreadSchema, updateAiWorkspaceThreadSchema, type AiWorkspaceDraft, type AiWorkspaceThread,
} from '../../shared/aiWorkspace';
import { matchesSearch } from '../../shared/arabicSearch';
import { aiWorkspaceProjectId } from '../../shared/aiWorkspaceProjects';
import { currentBusinessActor, requireAuth } from '../auth';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { readLocalWorkspacePolicy } from './localSettings';
import { workspaceProjectAccess } from './projects';
import { firstWorkspaceInputs, workspaceTurnJournal } from './turnJournal';
import { redactEditorialExcerpt } from '../../shared/aiStudioGovernance';
import { oversightReasons, supervisionNotice, type OversightThread } from '../../shared/aiWorkspace';
import { recordAuditEntry } from '../businessAudit';
import { aiAdminUsageReportScope } from '../aiAdminUsageReports';
import type { AuthContext } from '../auth';

const listQuery = z.strictObject({
  q: z.string().trim().max(100).optional(),
  state: aiWorkspaceThreadState.default('active'),
  project: aiWorkspaceProjectId.optional(),
});
export const storedThread = z.strictObject({
  thread: aiWorkspaceThreadSchema, initialTitle: aiWorkspaceThreadTitle, explicitPlaceholder: z.literal(true).optional(),
});
type StoredThread = z.infer<typeof storedThread>;

/** Compute owner-only labels without writing message excerpts to metadata, audit or oversight. */
function ownedThreadSummaries(db: NewsroomDatabase, scope: string, rows: StoredThread[]) {
  const ids = rows.filter(({ thread, explicitPlaceholder, initialTitle }) =>
    !explicitPlaceholder && thread.title === initialTitle && isDefaultWorkspaceThreadTitle(initialTitle),
  ).map(row => row.thread.id);
  if (!ids.length) return rows.map(row => row.thread);
  const inputs = firstWorkspaceInputs(db, scope, ids);
  return rows.map(({ thread }) => {
    const input = inputs.get(thread.id)?.trim().split(/[\r\n]/u, 1)[0];
    if (!input) return thread;
    const text = redactEditorialExcerpt(input.replace(/https?:\/\/\S+/giu, '[رابط]'))
      .replace(/[\p{Cc}\p{Cf}]/gu, ' ').replace(/\s+/gu, ' ').trim();
    const chars = Array.from(text);
    const title = chars.length > 56 ? chars.slice(0, 55).join('').trimEnd() + '…' : text;
    return title ? { ...thread, title } : thread;
  });
}

function parseStoredThread(value: string | null): StoredThread | undefined {
  if (value === null) return;
  try {
    const parsed = storedThread.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* A damaged row is refused without exposing its contents. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من المحادثة المحفوظة.');
}

export function workspaceActorScope(db: NewsroomDatabase, req: Request, write = false) {
  const project = aiWorkspaceProjectId.optional().safeParse(req.query.project);
  if (!project.success) throw new BusinessWriteError(400, 'معرّف المشروع غير صالح.');
  const actor = project.data
    ? workspaceProjectAccess(db, req, project.data, write).actor
    : currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, write);
  if (!actor) throw new BusinessWriteError(401, 'انتهت صلاحية الجلسة. سجّل الدخول مجددًا.');
  const allowed = write ? actor.moduleAllowsNewWork?.('aiWorkspace') : actor.moduleAllowed?.('aiWorkspace');
  if (!allowed) throw new BusinessWriteError(403, 'مساحة الذكاء الاصطناعي غير متاحة لهذا الحساب.');
  return { actor, scope: workspaceScopeKey(actor.user, project.data), projectId: project.data };
}

export function workspaceScopeKey(user: { id: string; stationId?: string; departmentId?: string }, projectId?: string) {
  const dimensions = [user.id, user.stationId ?? null, user.departmentId ?? null];
  if (projectId) dimensions.push(projectId);
  return createHash('sha256').update(JSON.stringify(dimensions)).digest('hex');
}

const oversightQuery = z.strictObject({
  reason: z.enum(['quality', 'incident', 'compliance']),
  after: z.string().min(1).max(128).optional(),
  selection: z.strictObject({ id: aiWorkspaceThreadId, ownerId: z.string().min(1).max(128) }).optional(),
});

const threadPrefix = (scope: string) => 'aiWorkspace:thread:' + scope + ':';
const threadKey = (scope: string, id: string) => threadPrefix(scope) + id;
const draftKey = (scope: string, id: string) => 'aiWorkspace:draft:' + scope + ':' + id;
const ownerScope = (db: NewsroomDatabase, req: Request, write = false) => workspaceActorScope(db, req, write).scope;

export function requireActiveWorkspaceThread(db: NewsroomDatabase, scope: string, id: string, hold = false) {
  const key = threadKey(scope, id);
  const { thread } = currentThread(hold ? db.lockMeta(key) : db.getMeta(key));
  if (thread.state !== 'active') throw new BusinessWriteError(409, 'استعد المحادثة المؤرشفة قبل متابعة الرد.');
  return thread;
}

export function refreshWorkspaceThreadActivity(db: NewsroomDatabase, scope: string, id: string) {
  const key = threadKey(scope, id);
  const stored = currentThread(db.lockMeta(key));
  db.setMeta(key, JSON.stringify({ ...stored, thread: { ...stored.thread, updatedAt: new Date().toISOString() } } satisfies StoredThread));
}

function savedDraft(value: string | null): AiWorkspaceDraft {
  if (value === null) return { version: 0, text: '' };
  try {
    const parsed = aiWorkspaceDraftSchema.safeParse(JSON.parse(value));
    if (parsed.success) return parsed.data;
  } catch { /* Keep the damaged value for recovery and refuse to overwrite it. */ }
  throw new BusinessWriteError(503, 'تعذّر التحقق من المسودة المحفوظة.');
}

function currentThread(value: string | null) {
  const row = parseStoredThread(value);
  if (!row) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
  return row;
}

function sortRecent(left: AiWorkspaceThread, right: AiWorkspaceThread) {
  return right.updatedAt.localeCompare(left.updatedAt) || left.id.localeCompare(right.id);
}

/** Bound per-account indexes that participate in the existing SQLite/PostgreSQL backups. */
export function aiWorkspaceThreadsRouter(db: NewsroomDatabase, supervision = false): Router {
  const router = Router();
  const canReview = (actor: AuthContext) => supervision && actor.user.role === 'SUPER_ADMIN' &&
    !actor.user.customRoleId && actor.user.stationScopeIds == null && actor.can('system.settings') &&
    actor.moduleAllowed?.('aiWorkspace', actor.user.stationId) && !!aiAdminUsageReportScope(db, actor);
  router.use(requireAuth, (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/threads', (req, res) => {
    const query = listQuery.safeParse(req.query);
    if (!query.success) throw new BusinessWriteError(400, 'خيارات البحث غير صالحة.');
    const { q, state } = query.data;
    const result = db.transaction(() => {
      const { scope, actor, projectId } = workspaceActorScope(db, req);
      const rows = db.listMetadataWithPrefix(threadPrefix(scope)).flatMap(({ value }) => {
        const row = parseStoredThread(value);
        return row?.thread.state === state ? [row] : [];
      });
      const data = ownedThreadSummaries(db, scope, rows).filter(thread => !q || matchesSearch(q, thread.title)).sort(sortRecent);
      return { data, ...(!projectId && canReview(actor) && { canReview: true }) };
    });
    res.json(result);
  });

  if (supervision) router.post('/oversight', (req, res) => {
    const input = oversightQuery.safeParse(req.body);
    if (!input.success || Object.keys(req.query).length || !req.is('application/json')) {
      throw new BusinessWriteError(400, 'حدّد سبب الاطلاع.');
    }
    const { reason, selection, after } = input.data;
    const data = db.transaction(() => {
      const { actor } = workspaceActorScope(db, req);
      if (!canReview(actor) || req.auth!.user.stationId !== actor.user.stationId ||
        req.auth!.user.departmentId !== actor.user.departmentId) throw new BusinessWriteError(403, 'لا تتوفر صلاحية الإشراف في هذا النطاق.');
      const eligible = (user: AuthContext['user']) => user.isActive !== false && !user.deletedAt &&
        user.stationId === actor.user.stationId && user.departmentId === actor.user.departmentId;
      const logRead = (action: string) => recordAuditEntry(db, actor.user, action, 'aiWorkspace', 'oversight',
        'INFO', oversightReasons[reason]);
      if (selection) {
        const unavailable = () => new BusinessWriteError(404, 'المحادثة غير متاحة للإشراف.');
        const owner = db.getRow('users', selection.ownerId)?.d;
        if (!owner || !eligible(owner) || owner.id !== selection.ownerId) throw unavailable();
        const scope = workspaceScopeKey(owner);
        const stored = parseStoredThread(db.lockMeta(threadKey(scope, selection.id)))?.thread;
        if (stored?.id !== selection.id || !stored.supervised || stored.forkedFrom) throw unavailable();
        const turns = workspaceTurnJournal(db, scope, selection.id).list()
          .filter(turn => turn.state === 'complete').map(({ input, output, createdAt }) => ({ input, output, createdAt }));
        logRead('AI_SUPERVISION_READ');
        return { turns };
      }
      const owners = db.listCollection('users').map(row => row.d).filter(user => eligible(user) && (!after || user.id > after))
        .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      const page = owners.slice(0, 8);
      const threads: OversightThread[] = [];
      for (const owner of page) {
        for (const row of db.listMetadataWithPrefix(threadPrefix(workspaceScopeKey(owner)), aiWorkspaceThreadLimit)) {
          const thread = parseStoredThread(row.value)?.thread;
          if (thread?.supervised && !thread.forkedFrom) threads.push({ id: thread.id, ownerId: owner.id,
            name: owner.fullName, updatedAt: thread.updatedAt });
        }
      }
      logRead('AI_SUPERVISION_LIST');
      return { threads: threads.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt)),
        ...(owners.length > page.length && { next: page.at(-1)!.id }) };
    });
    res.json({ data });
  });

  router.post('/threads', (req, res) => {
    const input = createAiWorkspaceThreadSchema.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'بيانات المحادثة غير صالحة.');
    const { requestId, title } = input.data;
    const result = db.transaction(() => {
      const { actor, scope, projectId } = workspaceActorScope(db, req, true);
      const id = 'ai-thread-' + createHash('sha256').update(scope).update(requestId).digest('hex');
      const key = threadKey(scope, id);
      db.lockMeta('aiWorkspace:threadCreation:' + scope, '1');
      const existing = parseStoredThread(db.getMeta(key));
      if (existing) {
        if (existing.initialTitle !== title) throw new BusinessWriteError(409, 'معرّف الطلب مستخدم لمحادثة أخرى.');
        return { status: 200, data: ownedThreadSummaries(db, scope, [existing])[0] };
      }
      if (db.listMetadataWithPrefix(threadPrefix(scope)).length >= aiWorkspaceThreadLimit) {
        throw new BusinessWriteError(409, 'بلغت الحد الأقصى للمحادثات المحفوظة.');
      }
      const now = new Date().toISOString();
      const supervised = supervision && !projectId && !!actor.user.stationId && !!actor.user.departmentId;
      if (supervised && !input.data.supervisionAcknowledged) {
        throw new BusinessWriteError(409, supervisionNotice, 'AI_SUPERVISION_NOTICE');
      }
      const thread: AiWorkspaceThread = { id, title, state: 'active', version: 1, createdAt: now, updatedAt: now,
        ...(supervised && { supervised: true }) };
      db.setMeta(key, JSON.stringify({ thread, initialTitle: title } satisfies StoredThread));
      return { status: 201, data: thread };
    });
    res.status(result.status).json({ data: result.data });
  });

  router.get('/threads/:id', (req, res) => {
    const id = aiWorkspaceThreadId.safeParse(req.params.id);
    if (!id.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    const data = db.transaction(() => {
      const scope = ownerScope(db, req);
      return ownedThreadSummaries(db, scope, [currentThread(db.getMeta(threadKey(scope, id.data)))])[0];
    });
    res.json({ data });
  });

  router.get('/threads/:id/turns', (req, res) => {
    const id = aiWorkspaceThreadId.safeParse(req.params.id);
    if (!id.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    const data = db.transaction(() => {
      const scope = ownerScope(db, req);
      currentThread(db.getMeta(threadKey(scope, id.data)));
      return workspaceTurnJournal(db, scope, id.data).list().map(({ id, input, output, state, createdAt, provider, model, instructions, webResult }) => (
        { id, input, output, state, createdAt, provider, model, instructions, webResult }
      ));
    });
    res.json({ data });
  });

  router.post('/threads/:id/fork', (req, res) => {
    const sourceId = aiWorkspaceThreadId.safeParse(req.params.id);
    const input = forkAiWorkspaceThreadSchema.safeParse(req.body);
    if (!sourceId.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات تفرّع المحادثة غير صالحة.');
    const { requestId, turnId } = input.data;
    const result = db.transaction(() => {
      const scope = ownerScope(db, req, true);
      if (readLocalWorkspacePolicy(db, true).capabilities?.branching === false) {
        throw new BusinessWriteError(403, 'عطّلت الإدارة تفرّع المحادثات.', 'AI_WORKSPACE_CAPABILITY_DISABLED');
      }
      const source = currentThread(db.getMeta(threadKey(scope, sourceId.data))).thread;
      const id = 'ai-thread-' + createHash('sha256').update(scope).update('fork').update(requestId).digest('hex');
      const key = threadKey(scope, id);
      db.lockMeta('aiWorkspace:threadCreation:' + scope, '1');
      const existing = parseStoredThread(db.getMeta(key))?.thread;
      if (existing) {
        if (existing.forkedFrom?.threadId !== source.id || existing.forkedFrom.turnId !== turnId) {
          throw new BusinessWriteError(409, 'معرّف الطلب مستخدم لتفرّع آخر.');
        }
        return { data: existing, status: 200 };
      }
      if (db.listMetadataWithPrefix(threadPrefix(scope)).length >= aiWorkspaceThreadLimit) {
        throw new BusinessWriteError(409, 'بلغت الحد الأقصى للمحادثات المحفوظة.');
      }
      const turns = workspaceTurnJournal(db, scope, source.id).list();
      const index = turns.findIndex(turn => turn.id === turnId);
      const selected = turns[index];
      if (!selected || selected.state === 'pending') throw new BusinessWriteError(404, 'الرسالة المختارة غير متاحة للتفرّع.');
      const title = ('تفرّع من ' + source.title).slice(0, 160);
      const now = new Date().toISOString();
      const thread: AiWorkspaceThread = { id, title, state: 'active', version: 1, createdAt: now, updatedAt: now,
        forkedFrom: { threadId: source.id, turnId } };
      db.setMeta(key, JSON.stringify({ thread, initialTitle: title } satisfies StoredThread));
      db.setMeta(draftKey(scope, id), JSON.stringify({ version: 1, text: selected.input } satisfies AiWorkspaceDraft));
      workspaceTurnJournal(db, scope, id).initializeHistory(turns.slice(0, index));
      return { data: thread, status: 201 };
    });
    res.status(result.status).json({ data: result.data });
  });

  router.patch('/threads/:id', (req, res) => {
    const id = aiWorkspaceThreadId.safeParse(req.params.id);
    const input = updateAiWorkspaceThreadSchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات التعديل غير صالحة.');
    const { title, state, version } = input.data;
    const data = db.transaction(() => {
      const scope = ownerScope(db, req, true);
      const key = threadKey(scope, id.data);
      const { thread, initialTitle, explicitPlaceholder } = currentThread(db.lockMeta(key));
      if (thread.version !== version) throw new BusinessWriteError(409, 'تغيّرت المحادثة. أعد فتح نسختها الحالية.');
      const next: AiWorkspaceThread = {
        ...thread, title: title ?? thread.title, state: state ?? thread.state,
        version: version + 1, updatedAt: new Date().toISOString(),
      };
      const stored: StoredThread = { thread: next, initialTitle,
        explicitPlaceholder: title ? isDefaultWorkspaceThreadTitle(title) || undefined : explicitPlaceholder };
      db.setMeta(key, JSON.stringify(stored));
      return ownedThreadSummaries(db, scope, [stored])[0];
    });
    res.json({ data });
  });

  router.get('/threads/:id/draft', (req, res) => {
    const id = aiWorkspaceThreadId.safeParse(req.params.id);
    if (!id.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    const data = db.transaction(() => {
      const scope = ownerScope(db, req);
      currentThread(db.getMeta(threadKey(scope, id.data)));
      return savedDraft(db.getMeta(draftKey(scope, id.data)));
    });
    res.json({ data });
  });

  router.put('/threads/:id/draft', (req, res) => {
    const id = aiWorkspaceThreadId.safeParse(req.params.id);
    const input = aiWorkspaceDraftSchema.safeParse(req.body);
    if (!id.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    if (!input.success) throw new BusinessWriteError(400, 'بيانات المسودة غير صالحة.');
    const { text, version } = input.data;
    const data = db.transaction(() => {
      const scope = ownerScope(db, req, true);
      const { thread } = currentThread(db.lockMeta(threadKey(scope, id.data)));
      if (thread.state === 'archived') throw new BusinessWriteError(409, 'أعد المحادثة من الأرشيف لتعديل مسودتها.');
      const key = draftKey(scope, id.data);
      const current = savedDraft(db.lockMeta(key, JSON.stringify({ version: 0, text: '' } satisfies AiWorkspaceDraft)));
      if ((version === current.version || version === current.version - 1) && text === current.text) return current;
      if (version !== current.version) throw new BusinessWriteError(409, 'حُفظت مسودة أحدث. افتح نسختها قبل المتابعة.');
      const next: AiWorkspaceDraft = { version: version + 1, text };
      db.setMeta(key, JSON.stringify(next));
      refreshWorkspaceThreadActivity(db, scope, id.data);
      return next;
    });
    res.json({ data });
  });

  return router;
}
