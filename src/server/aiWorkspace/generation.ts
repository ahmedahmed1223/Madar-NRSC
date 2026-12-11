import { createHash, randomUUID } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import { aiWorkspaceThreadId } from '../../shared/aiWorkspace';
import { aiWorkspaceGenerationRequest, type AiWorkspaceGenerationEvent } from '../../shared/aiWorkspaceGeneration';
import { findUserRole } from '../../shared/rbac';
import { isCopilotRequestKey } from '../aiBudget';
import { effectiveAiServiceConfig } from '../aiServicePreferences';
import { requireAuth } from '../auth';
import type { AppConfig } from '../config';
import { CopilotConnectorError } from '../copilotConnectorResult';
import type { NewsroomDatabase } from '../db';
import { resolvePublishedStudioEvidence } from '../studioEvidenceRouter';
import { BusinessWriteError } from '../postgres/businessCommands';
import { prepareLocalAiAttemptRuntime, withAiAttemptSettlement } from './attemptGateway';
import { createLocalChatAdapter } from './localChat';
import { readWorkspaceProjectMemory } from './projectMemory';
import { permittedWorkspaceAgents, workspaceAgentFor } from './localAgents';
import { localWorkspaceContext } from './localContext';
import { resolveInheritedWorkspaceProjectInstructions } from './projects';
import { localWorkspaceServiceCloudDisabled, readLocalWorkspacePolicy } from './localSettings';
import { refreshWorkspaceThreadActivity, requireActiveWorkspaceThread, workspaceActorScope } from './threads';
import { workspaceTurnJournal } from './turnJournal';

const feature = 'GENERAL_CHAT';
const disabled = () => new BusinessWriteError(503, 'المحادثة المحلية غير مفعّلة. راجع إعدادات الذكاء الاصطناعي.');
const changed = () => new BusinessWriteError(409, 'تغيّرت إعدادات المحادثة أو صلاحياتك. أعد فتح المساعد.');
const startResponse = (res: Response) => {
  res.set({
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
    'Cache-Control': 'private, no-store, no-transform',
  });
  res.flushHeaders();
};
const emit = (res: Response, event: AiWorkspaceGenerationEvent) => {
  if (!res.destroyed && !res.writableEnded) res.write('data: ' + JSON.stringify(event) + '\n\n');
};

export function aiWorkspaceGenerationRouter(db: NewsroomDatabase, appConfig: AppConfig, options: {
  transport?: typeof createLocalChatAdapter;
  cloudDisabled?: () => boolean;
} = {}) {
  const router = Router();
  const makeAdapter = options.transport ?? createLocalChatAdapter;
  const cloudDisabled = options.cloudDisabled ?? localWorkspaceServiceCloudDisabled;
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  function readRuntime(hold = false) {
    const policy = readLocalWorkspacePolicy(db, hold);
    const service = effectiveAiServiceConfig(db, appConfig, hold);
    const enabled = cloudDisabled() && policy.enabled && service.generationEnabled && service.config.aiProviderEnabled.ollama &&
      policy.allowedModels.length > 0;
    return { service, policy, enabled };
  }

  router.get('/generation', (req, res) => {
    const data = db.transaction(() => {
      const { actor } = workspaceActorScope(db, req);
      const { policy, enabled } = readRuntime();
      return {
        enabled, allowedModels: enabled ? policy.allowedModels : [], defaultModel: enabled ? policy.defaultModel : null,
        requestKey: Date.now() + '.' + randomUUID(),
        allowedAgentIds: enabled ? permittedWorkspaceAgents(actor).map(profile => profile.id) : [],
      };
    });
    res.json({ data });
  });

  async function generate(req: Request, res: Response) {
    const input = aiWorkspaceGenerationRequest.safeParse(req.body);
    if (!input.success || !isCopilotRequestKey(input.data.requestKey)) throw new BusinessWriteError(400, 'بيانات طلب المحادثة غير صالحة.');
    const parsedId = req.params.id === undefined ? undefined : aiWorkspaceThreadId.safeParse(req.params.id);
    if (parsedId && !parsedId.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    const threadId = parsedId?.data;
    if (!threadId && (input.data.useMemory || input.data.useSharedMemory || input.data.useProjectMemory || input.data.agent || input.data.editorialDomain || input.data.evidence.length || req.query.project !== undefined)) {
      throw new BusinessWriteError(400, 'المحادثة المؤقتة مستقلة عن المشاريع والذاكرة الشخصية.');
    }
    if (threadId && input.data.temporaryHistory.length) throw new BusinessWriteError(400, 'لا تدمج سجل المحادثة المؤقتة بمحادثة دائمة.');
    const { requestKey, model, text, useMemory, useSharedMemory, useProjectMemory, editorialDomain, agent: agentId, temporaryHistory, evidence: references } = input.data;
    const start = db.transaction(() => {
      const { actor, scope, projectId } = workspaceActorScope(db, req, true);
      const runtime = readRuntime(true);
      if (!runtime.enabled) throw disabled();
      if (!runtime.policy.allowedModels.includes(model)) throw new BusinessWriteError(400, 'هذا النموذج غير متاح لحسابك.');
      if (threadId) requireActiveWorkspaceThread(db, scope, threadId, true);
      if (useProjectMemory && (!threadId || !projectId || temporaryHistory.length || !cloudDisabled() ||
          !runtime.service.config.aiProviderEnabled.ollama)) {
        throw new BusinessWriteError(400, 'تتاح ذاكرة المشروع بعد اختيارها في محادثة مشروع دائمة مع النموذج المحلي فقط.');
      }
      const agent = agentId ? workspaceAgentFor(actor, agentId, editorialDomain) : undefined;
      if (agentId && !agent) throw new BusinessWriteError(403, 'هذا الدور غير متاح ضمن صلاحيات حسابك.');
      const evidence = references.length ? resolvePublishedStudioEvidence(db, actor, references) : [];
      if (!evidence) throw new BusinessWriteError(409, 'تغيّرت إحدى المواد المختارة أو لم تعد متاحة. راجع الأدلة وأعد اختيارها.');
      const journal = threadId ? workspaceTurnJournal(db, scope, threadId) : undefined;
      const options = [useMemory, useSharedMemory, editorialDomain, references, agentId];
      const generationOptions = createHash('sha256')
        .update(JSON.stringify(useProjectMemory ? [...options, 'project-memory-v1'] : options)).digest('hex');
      const creation = journal?.begin(requestKey, { provider: 'ollama', model, input: text, options: generationOptions });
      if (creation?.replay === true) return { kind: 'replay' as const, turn: creation.turn };
      const identity = {
        actorId: actor.user.id, stationId: actor.user.stationId ?? null, departmentId: actor.user.departmentId ?? null,
        provider: 'ollama' as const, modelId: model, feature: agent ? 'AGENT_' + agent.role.toUpperCase() : feature,
      };
      const role = (findUserRole(actor.user, actor.roles)?.roleCode || actor.user.role).toUpperCase();
      const attempt = prepareLocalAiAttemptRuntime(db, runtime.service.config, identity);
      const count = attempt.take(role, { requestKey, scope: { ...identity },
        reauthorize: () => {
          const fresh = workspaceActorScope(db, req, true);
          return fresh.scope === scope ? (findUserRole(fresh.actor.user, fresh.actor.roles)?.roleCode || fresh.actor.user.role).toUpperCase() : undefined;
        },
      });
      if (!count.allowed) {
        if (count.denial === 'request-expired') throw new BusinessWriteError(409, 'انتهت مهلة المحاولة. ابدأ طلبًا جديدًا.');
        if (count.denial === 'request-repeated') throw new BusinessWriteError(409, 'سُجّل هذا الطلب من قبل. تحقق من المحادثة.');
        if (count.denial === 'access-changed') throw changed();
        if (count.budget.blocked) throw new BusinessWriteError(503, 'يتعذّر التحقق من حد الطلبات حاليًا.');
        throw new BusinessWriteError(429, 'بلغت حد طلبات الذكاء الاصطناعي المسموح.');
      }
      const programmeInstructions = projectId ? resolveInheritedWorkspaceProjectInstructions(db, req, projectId, true) : undefined;
      const projectMemory = useProjectMemory && threadId && projectId
        ? readWorkspaceProjectMemory(db, req, projectId, true) : undefined;
      const contextOptions = { actor, projectId, programmeInstructions, useMemory, useSharedMemory, projectMemory, editorialDomain, agent, evidence, temporaryHistory,
        history: journal?.list() ?? [], text };
      return {
        kind: 'generate' as const, runtime, scope, journal, attempt, contextOptions,
        context: localWorkspaceContext(db, contextOptions, true),
        turn: creation?.turn ?? { id: randomUUID(), createdAt: Date.now() },
      };
    });
    if (start.kind === 'replay') {
      startResponse(res);
      emit(res, { type: 'accepted', id: start.turn.id, createdAt: start.turn.createdAt, model });
      if (start.turn.output) emit(res, { type: 'delta', text: start.turn.output });
      emit(res, start.turn.state === 'complete' ? { type: 'complete' } : {
        type: 'interrupted', message: start.turn.state === 'pending' ? 'يجري إعداد الرد على طلبك السابق.' : 'توقف الرد السابق. يمكنك بدء محاولة جديدة.',
      });
      res.end();
      return;
    }

    const controller = new AbortController();
    const stop = () => { if (!res.writableEnded) controller.abort(); };
    res.once('close', stop);
    const recheck = () => db.transaction(() => {
      const fresh = workspaceActorScope(db, req, true);
      const runtime = readRuntime(true);
      if (!runtime.enabled || fresh.scope !== start.scope || runtime.policy.revision !== start.runtime.policy.revision ||
          runtime.service.revision !== start.runtime.service.revision) throw changed();
      if (threadId) requireActiveWorkspaceThread(db, start.scope, threadId, true);
      if (agentId && !workspaceAgentFor(fresh.actor, agentId, editorialDomain)) throw changed();
      if (references.length && !resolvePublishedStudioEvidence(db, fresh.actor, references)) throw changed();
      const programmeInstructions = fresh.projectId ? resolveInheritedWorkspaceProjectInstructions(db, req, fresh.projectId, true) : undefined;
      if (JSON.stringify(programmeInstructions) !== JSON.stringify(start.contextOptions.programmeInstructions)) throw changed();
      return fresh.actor;
    });
    const adapter = makeAdapter({ enabled: start.runtime.enabled, cloudDisabled: cloudDisabled(), models: start.runtime.policy.allowedModels });
    let output = '';
    let checkpoint = 0;
    let lastAccessCheck = 0;
    let completed = false;
    // The adapter checks the model without employee text first. The last check precedes the localhost chat POST.
    const beforeChat = () => db.transaction(() => {
      const actor = recheck();
      const projectId = start.contextOptions.projectId;
      let projectMemory: ReturnType<typeof readWorkspaceProjectMemory> | undefined;
      if (useProjectMemory) {
        // Before employee text reaches the adapter, require the permanent thread,
        // local-only runtime policy and the fixed, direct Ollama transport.
        if (!threadId || !projectId || temporaryHistory.length || !cloudDisabled() ||
            adapter.destination !== 'http://127.0.0.1:11434/api/chat') throw changed();
        projectMemory = readWorkspaceProjectMemory(db, req, projectId, true);
        if (projectMemory.revision !== start.contextOptions.projectMemory?.revision) throw changed();
      }
      if (localWorkspaceContext(db, { ...start.contextOptions, actor, projectMemory }, true).revision !== start.context.revision) throw changed();
    });
    startResponse(res);
    emit(res, { type: 'accepted', id: start.turn.id, createdAt: start.turn.createdAt, model, instructions: start.context.instructionLabels });
    try {
      await withAiAttemptSettlement(start.attempt.accounting, async () => {
        try {
          // Do not pass the message buffer to any transport until the context
          // passes the local-only gate. The direct adapter repeats it before its POST.
          if (useProjectMemory) beforeChat();
          for await (const event of adapter.stream({ model, messages: start.context.messages, signal: controller.signal, beforeChat })) {
            if (controller.signal.aborted) throw new CopilotConnectorError('delivery-unknown');
            if (Date.now() - lastAccessCheck > 1000 || event.type === 'done') {
              beforeChat();
              lastAccessCheck = Date.now();
            }
            if (event.type === 'delta') {
              if (output.length + event.text.length > 24_000) throw new CopilotConnectorError('provider-invalid');
              output += event.text;
              if (output.length - checkpoint >= 4096) {
                start.journal?.write(start.turn.id, output, 'pending');
                checkpoint = output.length;
              }
              emit(res, { type: 'delta', text: event.text });
            } else if (event.type === 'usage') {
              start.attempt.accounting?.observe({
                usage: { input: event.promptEvalCount, output: event.evalCount, total: event.promptEvalCount + event.evalCount },
                cost: { kind: 'actual', amount: '0', currency: 'USD' }, latencyMs: event.elapsedMs,
              });
            } else {
              completed = true;
            }
          }
          if (!completed) throw new CopilotConnectorError('provider-invalid');
          db.transaction(() => {
            beforeChat();
            start.journal?.write(start.turn.id, output, 'complete');
            if (threadId) refreshWorkspaceThreadActivity(db, start.scope, threadId);
          });
          return output;
        } catch (error) {
          if (error instanceof BusinessWriteError || error instanceof CopilotConnectorError) throw error;
          throw new CopilotConnectorError('provider-failure');
        }
      }, value => !value);
      emit(res, { type: 'complete' });
    } catch (error) {
      try { start.journal?.write(start.turn.id, output, 'interrupted'); }
      catch { /* The durable checkpoint, if one exists, remains available to the owner. */ }
      emit(res, { type: 'interrupted', message: error instanceof BusinessWriteError
        ? error.message : 'تعذّر إكمال الرد من النموذج المحلي. يمكنك مراجعة المحاولة وإعادة الإرسال.' });
    } finally {
      res.off('close', stop);
      if (!res.writableEnded) res.end();
    }
  }

  router.post('/threads/:id/generate', generate);
  router.post('/temporary/generate', generate);
  return router;
}
