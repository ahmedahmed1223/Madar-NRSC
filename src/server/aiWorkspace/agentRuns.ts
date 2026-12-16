import { createHash, randomUUID } from 'node:crypto';
import type { AuthContext } from '../auth';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { agentPlan, agentRun, agentRunCommand, agentStageDraft, stagePrompt, STAGE_LEASE_MS, type AgentRun, type AgentRunCommand, type AgentRunView, type AgentStageDraft } from '../../shared/aiWorkspaceAgentRuns';
import { aiWorkspaceProjectId } from '../../shared/aiWorkspaceProjects';
import { effectiveAiServiceConfig } from '../aiServicePreferences';
import { requireAuth } from '../auth';
import { recordAuditEntry } from '../businessAudit';
import type { AppConfig } from '../config';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { permittedWorkspaceAgents } from './localAgents';
import { localWorkspaceServiceCloudDisabled, readLocalWorkspacePolicy } from './localSettings';
import { projectForActor, workspaceProjectAccess } from './projects';
import { permittedChatRoutes } from './remoteChat';
import { workspaceActorScope } from './threads';

const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const storedDraft = agentStageDraft.extend({ binding: z.string().regex(/^[a-f0-9]{64}$/) });
const draftKey = (scope: string, id: string) => 'aiWorkspace:agentStageDraft:' + scope + ':' + id;
const projectRunsKey = (projectId: string) => 'aiWorkspace:projectAgentRuns:' + projectId;
const projectIndex = z.array(z.strictObject({ scope: z.string().regex(/^[a-f0-9]{64}$/), id: z.uuid() }));
const responseSchema = z.enum(['ready', 'revise']);
const reviewsSchema = z.array(z.strictObject({ userId: z.string(), response: responseSchema }));
const reviewKey = (scope: string, run: AgentRun) =>
  'aiWorkspace:stageReview:' + digest([scope, run.projectId, run.id, run.revision]);
const binding = (database: string, scope: string, run: AgentRun) =>
  digest([database, scope, run.id, run.index, run.agents[run.index], run.attempts.length, run.revision, run.updatedAt]);
const conflict = () => new BusinessWriteError(409, 'تغيّرت المهمة أو المرحلة. حدّث سجل الأعمال قبل المتابعة.');
const forbidden = () => new BusinessWriteError(403, 'لم تعد أدوار المساعد أو سياسة المحادثة تتيح هذا العمل.');

// Human-only coordination. This path never invokes a model, starts an L2/L3 run,
// acquires source access or performs an editorial action.
function advance(run: AgentRun, command: AgentRunCommand, now: number, draft?: AgentStageDraft) {
  if (command.revision !== run.revision || run.phase === 'cancelled' || run.phase === 'done') throw conflict();
  const agent = run.agents[run.index];
  if (!agent) throw conflict();
  const attempts = run.attempts.filter(item => item.agent === agent);
  const latest = attempts.at(-1);
  if (command.action === 'cancel') {
    run.phase = 'cancelled';
    run.paused = false;
  } else if (command.action === 'resume' && run.paused) {
    run.paused = false;
  } else if (run.paused) {
    throw conflict();
  } else if (command.action === 'draft') {
    if (run.phase !== 'active' || run.generations?.at(-1)?.state === 'running' || attempts.length >= run.attemptLimit) throw conflict();
    if (!command.text && !draft) throw conflict();
    draft = command.text ? { version: run.revision + 1, text: command.text } : undefined;
  } else if (command.action === 'recover') {
    const pending = run.generations?.at(-1);
    if (run.phase !== 'active' || pending?.state !== 'running' || pending.agent !== agent ||
      now - pending.startedAt < STAGE_LEASE_MS) throw conflict();
    // Close the abandoned attempt without starting a provider, advancing the
    // stage, resetting the attempt budget, or accepting a late response.
  } else if (command.action === 'confirm' && run.phase === 'plan') {
    run.phase = 'active';
    run.confirmedAt = now;
  } else if (command.action === 'pause' && run.phase !== 'plan') {
    run.paused = true;
  } else if (command.action === 'submit' && run.phase === 'active' && attempts.length < run.attemptLimit) {
    run.attempts.push({ agent, status: 'submitted', submittedAt: now, text: command.text });
    run.phase = 'review';
  } else if ((command.action === 'approve' || command.action === 'retry') && run.phase === 'review' && latest?.status === 'submitted') {
    if (command.action === 'retry' && attempts.length >= run.attemptLimit) {
      throw new BusinessWriteError(409, 'استُنفدت محاولات هذه المرحلة. يمكنك اعتماد المخرج أو إلغاء المهمة.');
    }
    latest.status = command.action === 'approve' ? 'approved' : 'returned';
    latest.reviewedAt = now;
    if (command.action === 'approve') run.index++;
    run.phase = run.index === run.agents.length ? 'done' : 'active';
  } else {
    throw conflict();
  }
  const inflight = run.generations?.at(-1);
  if (inflight?.state === 'running') inflight.state = 'interrupted';
  run.revision++;
  run.updatedAt = now;
  if (run.phase === 'active' && draft) return { version: run.revision, text: draft.text };
}

function parseStored<T>(schema: z.ZodType<T>, raw: string) {
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    throw new BusinessWriteError(503, 'تعذّر التحقق من سجل أعمال الوكلاء.');
  }
}

// A 7.10 writer can advance a run without touching its sidecar. Ignore such drafts
// and remove them on the next successful write, never during a read-only request.
function readDraft(db: NewsroomDatabase, scope: string, run: AgentRun, database: string) {
  if (run.phase !== 'active' || run.generations?.at(-1)?.state === 'running') return;
  const raw = db.getMeta(draftKey(scope, run.id));
  if (raw === null) return;
  const value = parseStored(storedDraft, raw);
  if (value.version !== run.revision || value.binding !== binding(database, scope, run)) return;
  return { version: value.version, text: value.text };
}

// Personal indexes and generation leases outlive a project membership.
function checkAgentProject(db: NewsroomDatabase, actor: AuthContext, run: Pick<AgentRun, 'projectId'>, write: boolean) {
  if (!run.projectId) return;
  const { role } = projectForActor(db, actor, run.projectId, write);
  if (write && role === 'VIEWER') throw forbidden();
}

/** Read-only check for cloud /review preflight without mutating revisions or claiming a stage lease. */
export function validateStageLease(
  db: NewsroomDatabase,
  scope: string,
  actor: AuthContext,
  target: { id: string; revision: number; agent: string; text: string },
) {
  const prefix = 'aiWorkspace:agentRuns:' + scope;
  const key = prefix + ':' + target.id;
  const ids = parseStored(z.array(z.uuid()), db.getMeta(prefix) ?? '[]');
  if (!ids.includes(target.id)) throw conflict();
  const run = parseStored(agentRun, db.getMeta(key) ?? '');
  checkAgentProject(db, actor, run, true);
  if (run.id !== target.id || readDraft(db, scope, run, db.dbId)) throw conflict();
  if (run.phase !== 'active' || run.paused || run.agents[run.index] !== target.agent) throw conflict();
  const allowed = permittedWorkspaceAgents(actor);
  if (!run.agents.every(id => allowed.some(item => item.id === id))) throw forbidden();
  if (run.revision !== target.revision || stagePrompt(run) !== target.text) throw conflict();
  const generations = run.generations ?? [];
  const previous = generations.at(-1);
  if (previous?.state === 'running' && Date.now() - previous.startedAt < STAGE_LEASE_MS) throw conflict();
  const agent = run.agents[run.index]!;
  if (generations.filter(g => g.agent === agent).length >= run.attemptLimit) throw conflict();
}

// Called only inside the gateway's existing transactions. Run mutations and
// stage starts share the same scope lock, so a concurrent command supersedes the
// in-flight attempt, even if its model response arrives after a resume.
export function localStageLease(db: NewsroomDatabase, scope: string, actor: AuthContext, ip: string | undefined,
  target: { id: string; revision: number; agent: string; model: string; text: string }) {
  const prefix = 'aiWorkspace:agentRuns:' + scope;
  const key = prefix + ':' + target.id;
  const read = () => {
    const ids = parseStored(z.array(z.uuid()), db.lockMeta(prefix, '[]'));
    if (!ids.includes(target.id)) throw conflict();
    const run = parseStored(agentRun, db.getMeta(key) ?? '');
    if (run.id !== target.id || readDraft(db, scope, run, db.dbId)) throw conflict();
    if (run.phase !== 'active' || run.paused || run.agents[run.index] !== target.agent) throw conflict();
    return run;
  };
  const authorize = (run: AgentRun, current: AuthContext) => {
    checkAgentProject(db, current, run, true);
    const allowed = permittedWorkspaceAgents(current);
    if (!run.agents.every(id => allowed.some(item => item.id === id))) throw forbidden();
  };
  const persist = (run: AgentRun, event: string) => {
    db.setMeta(key, JSON.stringify(agentRun.parse(run)));
    if (event === 'START') db.deleteMeta(draftKey(scope, run.id));
    recordAuditEntry(db, actor.user, 'AI_AGENT_STAGE_' + event, 'aiWorkspaceAgentRun', run.id, 'INFO',
      'revision=' + run.revision + ' agent=' + target.agent, ip);
  };
  const run = read();
  authorize(run, actor);
  if (run.revision !== target.revision || stagePrompt(run) !== target.text) throw conflict();
  const generations = run.generations ??= [];
  const previous = generations.at(-1);
  const now = Date.now();
  if (previous?.state === 'running') {
    if (now - previous.startedAt < STAGE_LEASE_MS) throw conflict();
    previous.state = 'interrupted';
  }
  const agent = run.agents[run.index]!;
  if (generations.filter(g => g.agent === agent).length >= run.attemptLimit) throw conflict();
  const id = randomUUID();
  generations.push({ id, agent, state: 'running', startedAt: now, model: target.model });
  run.updatedAt = now;
  run.revision++;
  persist(run, 'START');
  function current() {
    const latest = read();
    const item = latest.generations?.at(-1);
    if (latest.revision !== run.revision || item?.id !== id || item.state !== 'running') throw conflict();
    return { latest, item };
  }
  return {
    check: (fresh: AuthContext) => authorize(current().latest, fresh),
    settle: (text?: string, tokens?: number) => {
      const { latest, item } = current();
      item.tokens = tokens;
      if (text !== undefined) {
        if (!text.trim() || text.length > 2400) throw new BusinessWriteError(409, 'يتجاوز المخرج حدّ المرحلة. راجع النص يدويًا.');
        item.state = 'complete';
        advance(latest, { action: 'submit', revision: latest.revision, text }, Date.now());
        latest.attempts.at(-1)!.generationId = id;
      } else {
        item.state = 'interrupted';
        latest.revision++;
        latest.updatedAt = Date.now();
      }
      persist(latest, text === undefined ? 'INTERRUPTED' : 'SUBMIT');
    },
  };
}

export function aiWorkspaceAgentRunsRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  const epoch = randomUUID();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  function access(req: Request, write: boolean) {
    if (Object.keys(req.query).some(key => write || key !== 'before')) throw new BusinessWriteError(400, 'هذه المهام شخصية ولا تقبل نطاقًا خارجيًا.');
    const { actor, scope } = workspaceActorScope(db, req, write);
    const policy = readLocalWorkspacePolicy(db, write);
    const service = effectiveAiServiceConfig(db, config, write);
    const localReady = localWorkspaceServiceCloudDisabled() && policy.enabled && policy.allowedModels.length > 0 && service.config.aiProviderEnabled.ollama;
    const cloudReady = service.generationEnabled && policy.remote?.allowContext === true &&
      permittedChatRoutes(db, req, actor, undefined, service.config, policy.remote).length > 0;
    if (!service.generationEnabled || policy.capabilities?.agents === false || (!localReady && !cloudReady)) throw forbidden();
    const allowed = new Set(permittedWorkspaceAgents(actor).map(profile => profile.id));
    const readableProjects = new Set<string>();
    const visible = (plan: Pick<AgentRun, 'agents' | 'projectId'>) => {
      if (!plan.agents.every(id => allowed.has(id))) return false;
      if (!plan.projectId || readableProjects.has(plan.projectId)) return true;
      try {
        checkAgentProject(db, actor, plan, false);
        readableProjects.add(plan.projectId);
        return true;
      } catch (error) {
        if (error instanceof BusinessWriteError && (error.status === 403 || error.status === 404)) return false;
        throw error;
      }
    };
    const key = 'aiWorkspace:agentRuns:' + scope;
    // Only the ordered IDs share a lock. Each job's outputs live in their own record.
    const ids = parseStored(z.array(z.uuid()), (write ? db.lockMeta(key, '[]') : db.getMeta(key)) ?? '[]');
    // Persist a stable binding with the sidecar. Write consent also depends on the live session.
    const database = db.dbId;
    const currentAccess = digest([epoch, db.generation, db.tombstoneFloor(), actor.sessionId, policy.revision, service.revision]);
    const draftScope = (run: AgentRun) => digest([currentAccess, binding(database, scope, run)]);
    const currentDraft = (run: AgentRun) => readDraft(db, scope, run, database);
    const view = (run: AgentRun): AgentRunView => ({
      ...run, draft: run.paused ? undefined : currentDraft(run), draftScope: draftScope(run),
      ...(run.phase === 'done' && actor.can('cards.manage') && actor.moduleAllowsNewWork?.('assignments', actor.user.stationId || undefined)
        ? { canPreviewCard: true } : {}),
    });
    const load = (id: string) => {
      const raw = db.getMeta(key + ':' + id);
      if (raw === null) throw new BusinessWriteError(503, 'تعذّر تحميل المهمة المحفوظة.');
      const run = parseStored(agentRun, raw);
      if (run.id !== id) throw conflict();
      return run;
    };
    return { scope, ids, load, visible, view, draftScope, currentDraft, save(run: AgentRun, action: string, draft?: AgentStageDraft) {
      db.setMeta(key + ':' + run.id, JSON.stringify(agentRun.parse(run)));
      const sidecar = draftKey(scope, run.id);
      if (draft) db.setMeta(sidecar, JSON.stringify({ ...draft, binding: binding(database, scope, run) }));
      else db.deleteMeta(sidecar);
      if (action === 'create') db.setMeta(key, JSON.stringify([run.id, ...ids]));
      recordAuditEntry(db, actor.user, 'AI_AGENT_RUN_' + action.toUpperCase(), 'aiWorkspaceAgentRun', run.id,
        'INFO', 'revision=' + run.revision + ' approved=' + run.index + ' attempts=' + run.attempts.length, req.ip);
    } };
  }

  router.get('/agent-runs', (req, res) => {
    const before = z.uuid().optional().safeParse(req.query.before);
    if (!before.success) throw new BusinessWriteError(400, 'موضع السجل غير صالح.');
    res.json(db.transaction(() => {
      const { ids, load, visible, view } = access(req, false);
      const start = before.data ? ids.indexOf(before.data) + 1 : 0;
      if (before.data && !start) throw conflict();
      const data: AgentRunView[] = [];
      for (let i = start; i < ids.length; i++) {
        const record = load(ids[i]!);
        if (visible(record)) data.push(view(record));
        if (data.length === 10 || i - start === 29) {
          return { data, observedAt: Date.now(), next: i + 1 < ids.length ? ids[i] : null };
        }
      }
      return { data, observedAt: Date.now(), next: null };
    }));
  });

  router.get('/agent-runs/project/:projectId', (req, res) => {
    if (Object.keys(req.query).length) throw new BusinessWriteError(400, 'لا يقبل الطلب معاملات إضافية.');
    const parsedProjectId = aiWorkspaceProjectId.safeParse(req.params.projectId);
    if (!parsedProjectId.success) throw new BusinessWriteError(404, 'المشروع غير متاح.');
    res.json(db.transaction(() => {
      const { scope, visible, view } = access(req, false);
      const { project, actor, role } = workspaceProjectAccess(db, req, parsedProjectId.data, false);
      const editors = new Set([project.ownerId, ...project.members.filter(member => member.role === 'EDITOR').map(member => member.userId)]);
      const refs = parseStored(projectIndex, db.getMeta(projectRunsKey(parsedProjectId.data)) ?? '[]');
      const data: AgentRunView[] = [];
      const seen = new Set<string>();
      for (const ref of refs) {
        if (seen.has(ref.id)) continue;
        seen.add(ref.id);
        const raw = db.getMeta('aiWorkspace:agentRuns:' + ref.scope + ':' + ref.id);
        if (!raw) continue;
        const record = parseStored(agentRun, raw);
        if (record.id === ref.id && record.projectId === parsedProjectId.data && visible(record)) {
          const item: AgentRunView = ref.scope === scope ? view(record) : { ...record, draftScope: '' };
          if (record.phase === 'review' && !record.paused) {
            const feedback = parseStored(reviewsSchema, db.getMeta(reviewKey(ref.scope, record)) ?? '[]')
              .filter(row => editors.has(row.userId));
            const ready = feedback.filter(row => row.response === 'ready').length;
            const holder = db.getMeta(reviewKey(ref.scope, record) + ':holder');
            const held = holder && editors.has(holder) ? (holder === actor.user.id ? 'mine' : 'other') : undefined;
            item.peerReview = {
              held, canRelease: !!held && (held === 'mine' || ref.scope === scope),
              ready, revise: feedback.length - ready,
              canRespond: held !== 'other' && ref.scope !== scope && role !== 'VIEWER' && actor.moduleAllowsNewWork?.('aiWorkspace', project.stationId || undefined) === true,
              mine: feedback.find(row => row.userId === actor.user.id)?.response,
            };
          }
          data.push(item);
        }
      }
      return { data, observedAt: Date.now() };
    }));
  });

  // Advisory feedback on a specific submitted revision. Never advances the author's plan.
  router.post('/agent-runs/project/:projectId/review', (req, res) => {
    const parsed = z.strictObject({ id: z.uuid(), revision: z.int().positive(), response: responseSchema.or(z.enum(['claim', 'release'])) }).safeParse(req.body);
    if (!parsed.success) throw conflict();
    const { id, revision, response } = parsed.data;
    db.transaction(() => {
      const { scope, visible } = access(req, true);
      const { actor, project } = workspaceProjectAccess(db, req, req.params.projectId, true);
      const ref = parseStored(projectIndex, db.getMeta(projectRunsKey(project.id)) ?? '[]').find(item => item.id === id);
      if (!ref || (ref.scope === scope && response !== 'release')) throw forbidden();
      const run = parseStored(agentRun, db.lockMeta('aiWorkspace:agentRuns:' + ref.scope + ':' + id, ''));
      if (!visible(run) || run.projectId !== project.id || run.id !== id) throw forbidden();
      if (run.phase !== 'review' || run.paused || run.revision !== revision) throw conflict();
      const key = reviewKey(ref.scope, run);
      const holderKey = key + ':holder';
      const holder = db.lockMeta(holderKey, '');
      const active = holder && (holder === project.ownerId || project.members.some(m => m.userId === holder && m.role === 'EDITOR'));
      if (active && holder !== actor.user.id && ref.scope !== scope) throw conflict();
      if (response === 'release' || response === 'claim') {
        if (response === 'release' ? !active : holder === actor.user.id) return;
        db.setMeta(holderKey, response === 'claim' ? actor.user.id : '');
        recordAuditEntry(db, actor.user, 'AI_AGENT_PEER_REVIEW', 'aiWorkspaceAgentRun', id, 'INFO',
          'revision=' + revision + ' action=' + response, req.ip);
        return;
      }
      const entries = parseStored(reviewsSchema, db.lockMeta(key, '[]'));
      if (entries.some(row => row.userId === actor.user.id && row.response === response)) return;
      db.setMeta(key, JSON.stringify([...entries.filter(row => row.userId !== actor.user.id), { userId: actor.user.id, response }]));
      recordAuditEntry(db, actor.user, 'AI_AGENT_PEER_REVIEW', 'aiWorkspaceAgentRun', id, 'INFO',
        'revision=' + revision + ' response=' + response, req.ip);
    });
    res.json({ ok: true });
  });

  // A selected job can be outside the first page after a generation or a lost response.
  router.get('/agent-runs/:id', (req, res) => {
    if (Object.keys(req.query).length) throw new BusinessWriteError(400, 'لا تقبل المهمة نطاقًا خارجيًا.');
    res.json(db.transaction(() => {
      const { ids, load, visible, view } = access(req, false);
      const run = ids.includes(req.params.id) ? load(req.params.id) : undefined;
      if (!run || !visible(run)) throw new BusinessWriteError(404, 'المهمة غير متاحة لهذا الحساب.');
      return { data: view(run), observedAt: Date.now() };
    }));
  });

  router.post('/agent-runs', (req, res) => {
    const input = agentPlan.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'راجع المهمة والمراحل وحدّ المحاولات.');
    const data = db.transaction(() => {
      const { scope, ids, load, visible, view, save } = access(req, true);
      const plan = input.data;
      if (!visible(plan)) throw forbidden();
      if (plan.projectId) workspaceProjectAccess(db, req, plan.projectId, true);
      const previous = ids.includes(plan.id) ? load(plan.id) : undefined;
      if (previous) {
        if (!visible(previous) || previous.task !== plan.task || previous.suggestions !== plan.suggestions ||
            previous.attemptLimit !== plan.attemptLimit || previous.agents.join() !== plan.agents.join() ||
            previous.projectId !== plan.projectId) throw conflict();
        return view(previous);
      }
      const run: AgentRun = {
        id: plan.id,
        task: plan.task,
        agents: plan.agents,
        suggestions: plan.suggestions,
        attemptLimit: plan.attemptLimit,
        ...(plan.projectId ? { projectId: plan.projectId } : {}),
        revision: 1,
        phase: 'plan',
        paused: false,
        index: 0,
        updatedAt: Date.now(),
        attempts: [],
      };
      save(run, 'create');
      if (plan.projectId) {
        const key = projectRunsKey(plan.projectId);
        const existing = parseStored(projectIndex, db.lockMeta(key, '[]'));
        if (existing.some(ref => ref.id === run.id && ref.scope !== scope)) throw conflict();
        const updated = [{ scope, id: run.id }, ...existing.filter(item => item.id !== run.id)].slice(0, 100);
        db.setMeta(key, JSON.stringify(updated));
      }
      return view(run);
    });
    res.status(201).json({ data });
  });

  router.post('/agent-runs/:id', (req, res) => {
    const input = agentRunCommand.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'أمر المرحلة أو نص المخرج غير صالح.');
    const data = db.transaction(() => {
      const { ids, load, visible, view, draftScope, currentDraft, save } = access(req, true);
      const run = ids.includes(req.params.id) ? load(req.params.id) : undefined;
      if (!run || !visible(run)) throw new BusinessWriteError(404, 'المهمة غير متاحة لهذا الحساب.');
      if (run.projectId) workspaceProjectAccess(db, req, run.projectId, true);
      const command = input.data;
      const draft = currentDraft(run);
      if ((draft || command.draftScope) && command.draftScope !== draftScope(run)) throw conflict();
      const next = advance(run, command, Date.now(), draft);
      save(run, command.action === 'draft' && !command.text ? 'discard_draft' : command.action, next);
      return view(run);
    });
    res.json({ data });
  });
  return router;
}
