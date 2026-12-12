import { Router, type Request } from 'express';
import { z } from 'zod';
import { agentPlan, agentRun, agentRunCommand, type AgentRun, type AgentRunCommand } from '../../shared/aiWorkspaceAgentRuns';
import { effectiveAiServiceConfig } from '../aiServicePreferences';
import { requireAuth } from '../auth';
import { recordAuditEntry } from '../businessAudit';
import type { AppConfig } from '../config';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { permittedWorkspaceAgents } from './localAgents';
import { localWorkspaceServiceCloudDisabled, readLocalWorkspacePolicy } from './localSettings';
import { workspaceActorScope } from './threads';

const conflict = () => new BusinessWriteError(409, 'تغيّرت المهمة أو المرحلة. حدّث سجل الأعمال قبل المتابعة.');
const forbidden = () => new BusinessWriteError(403, 'لم تعد أدوار المساعد أو سياسة المحادثة المحلية تتيح هذا العمل.');

// Human-only coordination. This path never invokes a model, starts an L2/L3 run,
// acquires source access or performs an editorial action.
function advance(run: AgentRun, command: AgentRunCommand, now: number) {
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
  run.revision++;
  run.updatedAt = now;
}

function parseStored<T>(schema: z.ZodType<T>, raw: string) {
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    throw new BusinessWriteError(503, 'تعذّر التحقق من سجل أعمال الوكلاء.');
  }
}

export function aiWorkspaceAgentRunsRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  function access(req: Request, write: boolean) {
    if (Object.keys(req.query).some(key => write || key !== 'before')) throw new BusinessWriteError(400, 'هذه المهام شخصية ولا تقبل نطاقًا خارجيًا.');
    const { actor, scope } = workspaceActorScope(db, req, write);
    const policy = readLocalWorkspacePolicy(db, write);
    const service = effectiveAiServiceConfig(db, config, write);
    if (!localWorkspaceServiceCloudDisabled() || !policy.enabled || !policy.allowedModels.length ||
        !service.generationEnabled || !service.config.aiProviderEnabled.ollama) throw forbidden();
    const allowed = new Set(permittedWorkspaceAgents(actor).map(profile => profile.id));
    const visible = (plan: Pick<AgentRun, 'agents'>) => plan.agents.every(id => allowed.has(id));
    const key = 'aiWorkspace:agentRuns:' + scope;
    // Only the ordered IDs share a lock. Each job's outputs live in their own record.
    const ids = parseStored(z.array(z.uuid()), (write ? db.lockMeta(key, '[]') : db.getMeta(key)) ?? '[]');
    const load = (id: string) => {
      const raw = db.getMeta(key + ':' + id);
      if (raw === null) throw new BusinessWriteError(503, 'تعذّر تحميل المهمة المحفوظة.');
      return parseStored(agentRun, raw);
    };
    return { ids, load, visible, save(run: AgentRun, action: string) {
      db.setMeta(key + ':' + run.id, JSON.stringify(run));
      if (action === 'create') db.setMeta(key, JSON.stringify([run.id, ...ids]));
      recordAuditEntry(db, actor.user, 'AI_AGENT_RUN_' + action.toUpperCase(), 'aiWorkspaceAgentRun', run.id,
        'INFO', 'revision=' + run.revision + ' approved=' + run.index + ' attempts=' + run.attempts.length, req.ip);
    } };
  }

  router.get('/agent-runs', (req, res) => {
    const before = z.uuid().optional().safeParse(req.query.before);
    if (!before.success) throw new BusinessWriteError(400, 'موضع السجل غير صالح.');
    res.json(db.transaction(() => {
      const { ids, load, visible } = access(req, false);
      const start = before.data ? ids.indexOf(before.data) + 1 : 0;
      if (before.data && !start) throw conflict();
      const data: AgentRun[] = [];
      for (let i = start; i < ids.length; i++) {
        const record = load(ids[i]!);
        if (visible(record)) data.push(record);
        if (data.length === 10 || i - start === 29) {
          return { data, next: i + 1 < ids.length ? ids[i] : null };
        }
      }
      return { data, next: null };
    }));
  });

  router.post('/agent-runs', (req, res) => {
    const input = agentPlan.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'راجع المهمة والمراحل وحدّ المحاولات.');
    const data = db.transaction(() => {
      const { ids, load, visible, save } = access(req, true);
      const plan = input.data;
      if (!visible(plan)) throw forbidden();
      const previous = ids.includes(plan.id) ? load(plan.id) : undefined;
      if (previous) {
        if (!visible(previous) || previous.task !== plan.task || previous.suggestions !== plan.suggestions ||
            previous.attemptLimit !== plan.attemptLimit || previous.agents.join() !== plan.agents.join()) throw conflict();
        return previous;
      }
      const run: AgentRun = { ...plan, revision: 1, phase: 'plan', paused: false, index: 0, updatedAt: Date.now(), attempts: [] };
      save(run, 'create');
      return run;
    });
    res.status(201).json({ data });
  });

  router.post('/agent-runs/:id', (req, res) => {
    const input = agentRunCommand.safeParse(req.body);
    if (!input.success) throw new BusinessWriteError(400, 'أمر المرحلة أو نص المخرج غير صالح.');
    const data = db.transaction(() => {
      const { ids, load, visible, save } = access(req, true);
      const run = ids.includes(req.params.id) ? load(req.params.id) : undefined;
      if (!run || !visible(run)) throw new BusinessWriteError(404, 'المهمة غير متاحة لهذا الحساب.');
      advance(run, input.data, Date.now());
      save(run, input.data.action);
      return run;
    });
    res.json({ data });
  });
  return router;
}
