import { createHash, randomUUID } from 'node:crypto';
import { assistantReportQuery } from '../../shared/assistantReportQuery';
import { localGuideRequest } from '../../shared/assistantGuideIntent';
import { Router, type Request, type RequestHandler, type Response } from 'express';
import { defaultWorkspaceCapabilities } from '../../shared/aiWorkspaceLocalSettings';
import { projectForActor } from './projects';
import { aiWorkspaceThreadId } from '../../shared/aiWorkspace';
import { aiWorkspaceGenerationRequest, workspaceWebResultSchema, type AiWorkspaceGenerationEvent, type WorkspaceWebResult } from '../../shared/aiWorkspaceGeneration';
import { recordAuditEntry } from '../businessAudit';
import { disclosureReview, dispatchChat, permittedChatRoutes, workspaceRole } from './remoteChat';
import { streamWorkspaceProvider } from './providerStream';
import { createAiBudget, isCopilotRequestKey } from '../aiBudget';
import { hasAiMonetaryBudgets } from '../aiMonetaryBudget';
import { openAiWebSearchCeiling } from '../aiWebSearchPricing';
import { effectiveAiServiceConfig } from '../aiServicePreferences';
import { requireAuth } from '../auth';
import type { AppConfig } from '../config';
import { CopilotConnectorError, copilotProviderNotice } from '../copilotConnectorResult';
import type { NewsroomDatabase } from '../db';
import { resolveWorkspaceEvidence } from '../studioEvidenceRouter';
import { verifyTranscriptEvidence } from './transcriptEvidence';
import { moduleAllowed } from '../moduleAccess';
import { BusinessWriteError } from '../postgres/businessCommands';
import { resolveActiveRecordContext } from './activeRecordContext';
import { hydrateAgentToolContext } from './agentTools';
import { archiveSelection, archiveStillVisible, stationArchiveQuotes } from './archiveCitations';
import { prepareAiAttemptRuntime, prepareLocalAiAttemptRuntime, providerManagedWebSearch, withAiAttemptSettlement } from './attemptGateway';
import { createLocalChatAdapter } from './localChat';
import { readWorkspaceProjectMemory } from './projectMemory';
import { permittedWorkspaceAgents, workspaceAgentFor } from './localAgents';
import { localWorkspaceContext } from './localContext';
import { resolveInheritedWorkspaceProjectInstructions } from './projects';
import { localWorkspaceServiceCloudDisabled, readLocalWorkspacePolicy } from './localSettings';
import { refreshWorkspaceThreadActivity, requireActiveWorkspaceThread, workspaceActorScope } from './threads';
import { z } from 'zod';
import { localStageLease, validateStageLease } from './agentRuns';
import { workspaceTurnJournal } from './turnJournal';
import { canOfferWorkspaceSpeech, workspaceSpeech } from './speech';
import { workspaceImages } from './images';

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
  remoteTransport?: typeof streamWorkspaceProvider;
  rateLimiter?: RequestHandler;
} = {}) {
  const router = Router();
  const makeAdapter = options.transport ?? createLocalChatAdapter;
  const cloudDisabled = options.cloudDisabled ?? localWorkspaceServiceCloudDisabled;
  router.use(requireAuth, (_req, res, next) => { res.set('Cache-Control', 'private, no-store'); next(); });

  function readRuntime(hold = false) {
    const policy = readLocalWorkspacePolicy(db, hold);
    const service = effectiveAiServiceConfig(db, appConfig, hold);
    // Narrow the fresh policy snapshot. A pinned route never grants a new destination.
    const pin = service.featureRoutes.assistant;
    if (pin !== undefined) {
      policy.allowedModels = policy.allowedModels.filter(id => pin?.provider === 'ollama' && id === pin.model);
      policy.defaultModel = policy.allowedModels[0] ?? null;
      if (policy.remote) policy.remote.routes = policy.remote.routes.filter(route =>
        route.provider === pin?.provider && route.model === pin.model);
    }
    const enabled = cloudDisabled() && policy.enabled && service.generationEnabled && service.config.aiProviderEnabled.ollama &&
      policy.allowedModels.length > 0;
    return { service, policy, enabled, capabilities: policy.capabilities ?? defaultWorkspaceCapabilities };
  }

  function webEnabled(policy: ReturnType<typeof readRuntime>['policy'], model: string,
    { actor, projectId }: ReturnType<typeof workspaceActorScope>) {
    if (!policy.remote?.webSearchModels?.includes(model)) return false;
    const blocked = policy.remote.webBlockedStations;
    if (!blocked?.length) return true;
    const projectStation = projectId && projectForActor(db, actor, projectId, false).stored.project.stationId;
    return !(actor.user.stationId && blocked.includes(actor.user.stationId) || projectStation && blocked.includes(projectStation));
  }

  router.get('/generation', (req, res) => {
    const data = db.transaction(() => {
      const workspaceIdentity = workspaceActorScope(db, req);
      const { actor, projectId } = workspaceIdentity;
      const { policy, service, enabled, capabilities } = readRuntime();
      const connections = service.generationEnabled
        ? permittedChatRoutes(db, req, actor, projectId, service.config, policy.remote) : [];
      const routes = connections.map(({ route }) => {
          if (route.provider !== 'openai' || !webEnabled(policy, route.model, workspaceIdentity)) return route;
          if (providerManagedWebSearch(service.config)) return { ...route, webSearch: true, providerBilling: true };
          const { aiUsage, aiUsageTextTariffs } = service.config;
          if (!hasAiMonetaryBudgets({ USD: aiUsage.monetaryBudgets.USD })) return { ...route, webSearchUnavailable: 'budget' };
          const now = Date.now();
          const rate = aiUsageTextTariffs.find(item => item.provider === 'openai' && item.modelId === route.model &&
            item.pricedAt <= now && now < item.validUntil);
          return openAiWebSearchCeiling(rate, now) ? { ...route, webSearch: true } : { ...route, webSearchUnavailable: 'tariff' };
        });
      return {
        enabled: enabled || routes.length > 0,
        ...(service.config.aiPersonalUsageSummaryEnabled && { points: createAiBudget(db, service.config.aiUsage).points(actor.user.id) }),
        browserSpeech: service.featureRoutes.speech === undefined || service.featureRoutes.speech === 'browser',
        ...(!projectId && canOfferWorkspaceSpeech(service, policy, connections) && { cloudSpeech: true }),
        ...(routes.length && { remoteRoutes: routes, remoteContext: policy.remote?.allowContext === true }),
        ...(routes.length && policy.remote?.allowHistoryOnly && { remoteHistory: true }),
        allowedModels: enabled ? policy.allowedModels : [], defaultModel: enabled ? policy.defaultModel : null,
        requestKey: Date.now() + '.' + randomUUID(),
        capabilities,
        allowedAgentIds: capabilities.agents && (enabled || routes.length && policy.remote?.allowContext) ? permittedWorkspaceAgents(actor).map(profile => profile.id) : [],
      };
    });
    res.json({ data });
  });

  async function generate(req: Request, res: Response) {
    const stage = req.params.stageId === undefined ? undefined : aiWorkspaceGenerationRequest
      .pick({ agent: true, model: true, text: true, requestKey: true, provider: true, disclosure: true })
      .partial({ provider: true, disclosure: true })
      .required({ agent: true, model: true, text: true, requestKey: true })
      .extend({ revision: z.int().positive(), id: z.uuid() }).safeParse({ ...req.body, id: req.params.stageId });
    if (stage && (!stage.success || Object.keys(req.query).length)) {
      throw new BusinessWriteError(400, 'بيانات المرحلة غير صالحة.');
    }
    const target = stage?.data;
    const input = aiWorkspaceGenerationRequest.safeParse(target ? {
      requestKey: target.requestKey, model: target.model, text: target.text, agent: target.agent,
      ...(target.provider ? { provider: target.provider } : {}),
      ...(target.disclosure ? { disclosure: target.disclosure } : {}),
    } : req.body);
    if (!input.success || !isCopilotRequestKey(input.data.requestKey)) throw new BusinessWriteError(400, 'بيانات طلب المحادثة غير صالحة.');
    if (localGuideRequest(input.data.text)) {
      throw new BusinessWriteError(422, 'افتح دليل مدار من مساعد مساحة العمل.', 'AI_LOCAL_GUIDE');
    }
    if (assistantReportQuery(input.data.text)) {
      throw new BusinessWriteError(422, 'تُقرأ هذه البيانات من مساعد مساحة العمل محليًا فقط.', 'AI_LOCAL_REPORT');
    }
    const parsedId = req.params.id === undefined ? undefined : aiWorkspaceThreadId.safeParse(req.params.id);
    if (parsedId && !parsedId.success) throw new BusinessWriteError(404, 'المحادثة غير متاحة.');
    const threadId = parsedId?.data;
    if (!target && !threadId && (input.data.useMemory || input.data.useSharedMemory || input.data.useProjectMemory || input.data.agent || input.data.editorialDomain || input.data.evidence.length || input.data.activeRecord || input.data.useTools || req.query.project !== undefined)) {
      throw new BusinessWriteError(400, 'المحادثة المؤقتة مستقلة عن المشاريع والذاكرة الشخصية.');
    }
    if (threadId && input.data.temporaryHistory.length) throw new BusinessWriteError(400, 'لا تدمج سجل المحادثة المؤقتة بمحادثة دائمة.');
    const { requestKey, model, text, useMemory, useSharedMemory, useProjectMemory, editorialDomain, agent: agentId, temporaryHistory, evidence: references, activeRecord: activeRecordRef, useTools } = input.data;
    const { provider = 'ollama', disclosure, regenerateFrom } = input.data;
    const webSearch = disclosure?.webSearch === true;
    const requireWebSearch = disclosure?.requireWebSearch === true;
    if (requireWebSearch && !webSearch) throw new BusinessWriteError(400, 'راجع اختيار بحث الويب قبل الإرسال.');
    const webMode = requireWebSearch ? 'web-search-required-v1' : 'web-search-v1';
    const remote = provider !== 'ollama';
    const reviewOnly = req.path.endsWith('/review');
    if (remote !== Boolean(disclosure) || reviewOnly && (!remote || disclosure?.confirmation)) {
      throw new BusinessWriteError(400, 'راجع وجهة الإرسال أولًا.');
    }
    const contextSelected = useMemory || useSharedMemory || useProjectMemory || references.length || editorialDomain || agentId || activeRecordRef || useTools;
    if (references.some(ref => ref.kind === 'transcript')) {
      const { actor } = db.transaction(() => workspaceActorScope(db, req, true));
      if (!actor.can('media.view') || !moduleAllowed(actor, 'media', actor.user.stationId) ||
          !await verifyTranscriptEvidence(db, actor.user.id, references)) {
        throw new BusinessWriteError(409, 'تعذّر التحقق من اقتباس مَشهد أو صلاحية قراءته. أعد البحث واختر المقطع مجددًا.');
      }
    }
    const start = db.transaction(() => {
      const workspaceIdentity = workspaceActorScope(db, req, true);
      const { actor, scope, projectId } = workspaceIdentity;
      const runtime = readRuntime(true);
      if (webSearch && (provider !== 'openai' || !webEnabled(runtime.policy, model, workspaceIdentity) ||
        target || regenerateFrom || contextSelected || disclosure.includeInstructions || disclosure.includeHistory || temporaryHistory.length)) {
        throw new BusinessWriteError(403, 'بحث الويب متاح للرسالة الحالية فقط بنموذج تسمح به الإدارة، دون سجل أو مرفقات أو ذاكرة.');
      }
      const connection = remote && runtime.service.generationEnabled
        ? permittedChatRoutes(db, req, actor, projectId, runtime.service.config, runtime.policy.remote)
          .find(item => item.route.provider === provider && item.route.model === model) : undefined;
      if (remote && (!connection || !disclosure || !runtime.policy.remote?.allowContext &&
          (contextSelected || disclosure.includeInstructions || (disclosure.includeHistory && !runtime.policy.remote?.allowHistoryOnly)) ||
          contextSelected && !disclosure.includeInstructions || temporaryHistory.length && !disclosure.includeHistory)) {
        throw new BusinessWriteError(403, 'النموذج أو السياق غير مسموح به. راجع إعدادات المحادثة.');
      }
      if (!remote && !runtime.enabled) throw disabled();
      if (!remote && !runtime.policy.allowedModels.includes(model)) throw new BusinessWriteError(400, 'هذا النموذج غير متاح لحسابك.');
      const { capabilities } = runtime;
      if ((capabilities.temporaryChat === false && !threadId && !target) ||
          (capabilities.regeneration === false && regenerateFrom) ||
          (!capabilities.history && (temporaryHistory.length || disclosure?.includeHistory)) ||
          (!capabilities.personalMemory && useMemory) || (!capabilities.sharedMemory && useSharedMemory) ||
          (!capabilities.projectMemory && useProjectMemory) || (!capabilities.evidence && (references.length || activeRecordRef)) ||
          (!capabilities.agents && (agentId || useTools)) || (!capabilities.editorialInstructions && editorialDomain) ||
          (editorialDomain && !actor.moduleAllowsNewWork?.(editorialDomain === 'news' ? 'editorialAi' : 'programmeAi'))) {
        throw new BusinessWriteError(403, 'عطّلت الإدارة إحدى القدرات المختارة. حدّث المحادثة وراجع خيارات الإرسال.', 'AI_WORKSPACE_CAPABILITY_DISABLED');
      }
      if (threadId) requireActiveWorkspaceThread(db, scope, threadId, true);
      if (useProjectMemory && (!threadId || !projectId || temporaryHistory.length || !remote && !runtime.enabled)) {
        throw new BusinessWriteError(400, 'تتاح ذاكرة المشروع بعد اختيارها في محادثة مشروع دائمة.');
      }
      const agent = agentId ? workspaceAgentFor(actor, agentId, editorialDomain) : undefined;
      if (agentId && !agent) throw new BusinessWriteError(403, 'هذا الدور غير متاح ضمن صلاحيات حسابك.');
      let stageLease: ReturnType<typeof localStageLease> | undefined;
      if (target) {
        if (reviewOnly) {
          validateStageLease(db, scope, actor, { id: target.id, revision: target.revision, agent: agentId!, text });
        } else {
          stageLease = localStageLease(db, scope, actor, req.ip, { id: target.id, revision: target.revision, agent: agentId!, model, text });
        }
      }
      const evidence = references.length ? resolveWorkspaceEvidence(db, actor, references) : [];
      if (!evidence) throw new BusinessWriteError(409, 'تغيّرت إحدى المواد المختارة أو لم تعد متاحة. راجع الأدلة وأعد اختيارها.');
      const activeRecord = activeRecordRef ? resolveActiveRecordContext(db, actor, activeRecordRef) : undefined;
      if (activeRecordRef && !activeRecord) {
        throw new BusinessWriteError(409, 'السجل المفتوح لم يعد متاحًا أو يخضع لقيد مشاركة أو حظر نشر.');
      }
      const archiveMode = agent?.id === 'archivist' && useTools;
      const archiveQuery = text.trim().replace(/^(?:اسأل الأرشيف|اسأل الارشيف|أرشيف|ارشيف)\s+/u, '').slice(0, 100);
      const archive = archiveMode && capabilities.evidence && archiveQuery.length >= 2
        ? stationArchiveQuotes(db, actor, archiveQuery) : undefined;
      if (archiveMode && (!archive || archive.quotes.length < archive.minimum)) {
        throw new BusinessWriteError(422, 'الأدلة المنشورة غير كافية. ابحث بكلمات موضوع محدّدة ضمن أرشيف محطتك.', 'AI_ARCHIVE_INSUFFICIENT');
      }
      const toolResults = archive ? [{
        tool: 'select_archive_quotes', title: 'أرشيف المحطة · اقتباسات موثّقة',
        text: ['اختر المراجع ذات الصلة. أعد أرقامها فقط بالشكل [1] [2] بلا نص إضافي، بحد أدنى ' + archive.minimum + ' مراجع مختلفة.',
          ...archive.quotes.map(ref => '[' + ref.number + '] ' + ref.quote)].join('\n'),
      }] : (useTools || agent) && capabilities.evidence
        ? hydrateAgentToolContext(db, actor, { activeRecord: activeRecordRef, agentId: agent?.id, query: text, useTools })
        : [];
      const journal = threadId ? workspaceTurnJournal(db, scope, threadId) : undefined;
      const options: unknown[] = [useMemory, useSharedMemory, editorialDomain, references, agentId];
      if (archive) options.push(archive.quotes.map(quote => [quote.source, quote.version]));
      if (activeRecord) options.push({ kind: activeRecord.kind, id: activeRecord.id, hash: activeRecord.revisionHash });
      if (toolResults.length) options.push(toolResults);
      if (regenerateFrom) options.push(regenerateFrom);
      if (remote) options.push(disclosure?.confirmation);
      if (webSearch) options.push(webMode);
      const generationOptions = createHash('sha256')
        .update(JSON.stringify(useProjectMemory ? [...options, 'project-memory-v1'] : options)).digest('hex');
      const creation = reviewOnly ? undefined : journal?.begin(requestKey, { provider, model, input: text, options: generationOptions });
      if (creation?.replay === true) return { kind: 'replay' as const, turn: creation.turn };
      const editorialInstructions = capabilities.editorialInstructions && (!remote || disclosure?.includeInstructions === true);
      const includeHistory = capabilities.history && (!remote || disclosure?.includeHistory === true);
      const programmeInstructions = editorialInstructions && projectId ? resolveInheritedWorkspaceProjectInstructions(db, req, projectId, true) : undefined;
      const projectMemory = useProjectMemory && threadId && projectId
        ? readWorkspaceProjectMemory(db, req, projectId, true) : undefined;
      const turns = (includeHistory || regenerateFrom) && journal ? journal.list() : [];
      const selected = regenerateFrom ? turns.findIndex(item => item.id === regenerateFrom) : turns.length;
      if (regenerateFrom && (selected < 0 || turns[selected].input !== text || turns[selected].state === 'pending')) {
        throw new BusinessWriteError(409, 'تعذّر استرجاع الطلب الأصلي. حدّث المحادثة.');
      }
      const contextOptions = { actor, projectId, programmeInstructions, useMemory, useSharedMemory, projectMemory, editorialDomain, agent, evidence,
        ...(activeRecord ? { activeRecord } : {}), ...(toolResults.length ? { toolResults } : {}),
        temporaryHistory, editorialInstructions, history: includeHistory ? turns.slice(0, selected) : [], text };
      const context = localWorkspaceContext(db, contextOptions, true);
      const binding = [scope, req.auth!.sessionId, threadId, target ? { stageId: target.id, stageRevision: target.revision } : null, requestKey, provider, model, connection?.pin,
        runtime.policy.revision, runtime.service.revision, disclosure?.includeHistory, disclosure?.includeInstructions, ...options.slice(0, 5),
        activeRecordRef ?? null, useTools, useProjectMemory, regenerateFrom, ...(webSearch ? [webMode] : [])];
      const review = disclosure && disclosureReview(context, binding, disclosure.includeInstructions, disclosure.includeHistory, requireWebSearch);
      // This scope only controls the prompt. Each turn still needs its own signed
      // preview and the normal live permissions, policy and cost checks.
      if (reviewOnly && review) {
        const sessionWeb = provider === 'openai' && webEnabled(runtime.policy, model, workspaceIdentity);
        const sessionContext = !!runtime.policy.remote?.allowContext;
        const sessionScope = createHash('sha256').update(JSON.stringify([
          scope, req.auth!.sessionId, projectId, provider, model, connection?.pin,
          runtime.policy.revision, runtime.service.revision, sessionWeb, sessionContext, capabilities,
          [...actor.permissions].sort(),
        ])).digest('hex');
        return { kind: 'review' as const, review: {
          ...review,
          ...(runtime.policy.remote?.allowSessionApproval === false ? { requireIndividualReview: true }
            : threadId && !target ? { sessionScope, sessionWeb, sessionContext } : {}),
          ...(webSearch && { webSearch, ...(requireWebSearch && { requireWebSearch }), ...(providerManagedWebSearch(runtime.service.config) && { providerBilling: true }) }),
        } };
      }
      if (review && review.confirmation !== disclosure?.confirmation) throw new BusinessWriteError(409, 'تغيّر محتوى الإرسال. راجع النص مجددًا.');
      const identity = {
        actorId: actor.user.id, stationId: actor.user.stationId ?? null, departmentId: actor.user.departmentId ?? null,
        provider, modelId: model, feature: agent ? 'AGENT_' + agent.role.toUpperCase() : feature,
      };
      const role = workspaceRole(actor);
      const attempt = remote
        ? prepareAiAttemptRuntime(db, runtime.service.config, identity, { webSearch })
        : prepareLocalAiAttemptRuntime(db, runtime.service.config, identity);
      const count = attempt.take(role, { requestKey, scope: { ...identity },
        reauthorize: () => {
          const fresh = workspaceActorScope(db, req, true);
          return fresh.scope === scope ? workspaceRole(fresh.actor) : undefined;
        },
      });
      if (!count.allowed) {
        if (count.denial === 'request-expired') throw new BusinessWriteError(409, 'انتهت مهلة المحاولة. ابدأ طلبًا جديدًا.');
        if (count.denial === 'request-repeated') throw new BusinessWriteError(409, 'سُجّل هذا الطلب من قبل. تحقق من المحادثة.');
        if (count.denial === 'access-changed') throw changed();
        if (count.denial === 'points-exhausted') throw new BusinessWriteError(429, 'نفد رصيد النقاط. أعد المحاولة بعد التجديد.', 'AI_POINTS_BUDGET');
        if (count.denial === 'monetary-exhausted') throw new BusinessWriteError(429, 'بلغت خدمة المساعد سقف الإنفاق.');
        if (count.budget.blocked === 'unverified-cost') throw new BusinessWriteError(503, webSearch
          ? 'يتطلب بحث الويب تعرفة صالحة وميزانية بالدولار. يمكنك إيقاف البحث لهذه الرسالة.'
          : 'تعذّر تحديد تكلفة الطلب لهذا النموذج.');
        if (count.budget.blocked) throw new BusinessWriteError(503, 'يتعذّر التحقق من حد الطلبات حاليًا.');
        throw new BusinessWriteError(429, 'بلغت حد طلبات الذكاء الاصطناعي المسموح.');
      }
      return {
        kind: 'generate' as const, runtime, scope, journal, attempt, contextOptions,
        context, review, connection, binding, role, stageLease, activeRecord, toolResults, archive,
        turn: creation?.turn ?? { id: randomUUID(), createdAt: Date.now() },
      };
    });
    if (start.kind === 'review') {
      res.json({ data: start.review });
      return;
    }
    if (start.kind === 'replay') {
      startResponse(res);
      emit(res, { type: 'accepted', id: start.turn.id, createdAt: start.turn.createdAt, model });
      if (start.turn.output) emit(res, { type: 'delta', text: start.turn.output });
      emit(res, start.turn.state === 'complete' ? { type: 'complete', webResult: start.turn.webResult } : {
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
      if (webSearch && !webEnabled(runtime.policy, model, fresh)) throw changed();
      if (remote && (!runtime.service.generationEnabled || workspaceRole(fresh.actor) !== start.role ||
        !permittedChatRoutes(db, req, fresh.actor, fresh.projectId, runtime.service.config, runtime.policy.remote)
          .some(item => item.route.provider === provider && item.route.model === model &&
            JSON.stringify(item.pin) === JSON.stringify(start.connection?.pin)))) throw changed();
      if (!remote && !runtime.enabled || fresh.scope !== start.scope || runtime.policy.revision !== start.runtime.policy.revision ||
          runtime.service.revision !== start.runtime.service.revision) throw changed();
      if (threadId) requireActiveWorkspaceThread(db, start.scope, threadId, true);
      start.stageLease?.check(fresh.actor);
      if (agentId && !workspaceAgentFor(fresh.actor, agentId, editorialDomain)) throw changed();
      if (start.archive && !archiveStillVisible(db, fresh.actor, start.archive)) throw changed();
      if (!start.archive && start.toolResults.length) {
        const tools = hydrateAgentToolContext(db, fresh.actor, { activeRecord: activeRecordRef, agentId, query: text, useTools });
        if (JSON.stringify(tools) !== JSON.stringify(start.toolResults)) throw changed();
      }
      if (references.length && !resolveWorkspaceEvidence(db, fresh.actor, references)) throw changed();
      if (activeRecordRef) {
        const freshRecord = resolveActiveRecordContext(db, fresh.actor, activeRecordRef);
        if (!freshRecord || freshRecord.revisionHash !== start.activeRecord?.revisionHash) throw changed();
      }
      const programmeInstructions = start.contextOptions.editorialInstructions && fresh.projectId ? resolveInheritedWorkspaceProjectInstructions(db, req, fresh.projectId, true) : undefined;
      if (JSON.stringify(programmeInstructions) !== JSON.stringify(start.contextOptions.programmeInstructions)) throw changed();
      return fresh.actor;
    });
    const adapter = remote ? undefined : makeAdapter({ enabled: start.runtime.enabled, cloudDisabled: cloudDisabled(), models: start.runtime.policy.allowedModels });
    let output = '';
    let selection = '';
    let checkpoint = 0;
    let lastAccessCheck = 0;
    let completed = false;
    // Revalidate the reviewed sources before dispatch and while streaming.
    const beforeChat = () => db.transaction(() => {
      const actor = recheck();
      if (start.stageLease && !remote && (!cloudDisabled() || adapter?.destination !== 'http://127.0.0.1:11434/api/chat')) throw changed();
      const projectId = start.contextOptions.projectId;
      let projectMemory: ReturnType<typeof readWorkspaceProjectMemory> | undefined;
      if (useProjectMemory) {
        // Local memory must stay on the fixed loopback adapter. External use also requires a matching reviewed payload.
        if (!threadId || !projectId || temporaryHistory.length || !remote &&
            (!cloudDisabled() || adapter?.destination !== 'http://127.0.0.1:11434/api/chat')) throw changed();
        projectMemory = readWorkspaceProjectMemory(db, req, projectId, true);
        if (projectMemory.revision !== start.contextOptions.projectMemory?.revision) throw changed();
      }
      const current = localWorkspaceContext(db, { ...start.contextOptions, actor, projectMemory }, true);
      if (disclosure && start.review) {
        if (disclosureReview(current, start.binding, disclosure.includeInstructions, disclosure.includeHistory, requireWebSearch).confirmation !== start.review.confirmation) throw changed();
      } else if (current.revision !== start.context.revision) throw changed();
      return actor;
    });
    startResponse(res);
    let stageTokens: number | undefined;
    let webResult: WorkspaceWebResult | undefined;
    const instructions = (start.review?.instructionLabels ?? start.context.instructionLabels).map(label => label.slice(0, 500));
    emit(res, { type: 'accepted', id: start.turn.id, createdAt: start.turn.createdAt, model, instructions });
    try {
      await withAiAttemptSettlement(start.attempt.accounting, async () => {
        try {
          const append = (text: string) => {
            if (controller.signal.aborted) throw new CopilotConnectorError('delivery-unknown');
            if (Date.now() - lastAccessCheck > 3000) {
              beforeChat();
              lastAccessCheck = Date.now();
            }
            // Tool results can lose authorization between two deltas. Hold this answer until the final
            // recheck instead of storing or sending text based on a stale source.
            if (start.toolResults.length) {
              if (selection.length + text.length > 24_000) throw new CopilotConnectorError('provider-invalid');
              selection += text;
              return;
            }
            if (output.length + text.length > 24_000) throw new CopilotConnectorError('provider-invalid');
            output += text;
            if (output.length - checkpoint >= 4096) {
              start.journal?.write(start.turn.id, output, 'pending');
              checkpoint = output.length;
            }
            emit(res, { type: 'delta', text });
          };
          if (provider !== 'ollama' && start.connection && start.review) {
            const config = start.runtime.service.config;
            const { messages } = start.review;
            await dispatchChat(db, config, start.connection.route, start.connection.pin, start.role, beforeChat,
              start.attempt.canDispatchMonetary, secret => {
                recordAuditEntry(db, start.contextOptions.actor.user, 'AI_WORKSPACE_DISCLOSURE', 'aiWorkspace', start.turn.id,
                  'INFO', [provider, model, requireWebSearch ? 'web-search-required' : webSearch ? 'web-search-auto' : '', webSearch && providerManagedWebSearch(config) ? 'provider-billing' : '',
                    disclosure?.includeInstructions ? 'context' : '', disclosure?.includeHistory ? 'history' : ''].filter(Boolean).join(' · '), req.ip);
                return (options.remoteTransport ?? streamWorkspaceProvider)({
                  model, provider, messages, customOrigin: config.custom.origin, signal: controller.signal,
                  ...(webSearch && { webSearch, requireWebSearch, onWebResult: (result: WorkspaceWebResult) => {
                    webResult = workspaceWebResultSchema.parse(result);
                  } }),
                  onText: append, observe: usage => {
                    if (usage.usage?.total !== undefined) stageTokens = usage.usage.total;
                    start.attempt.accounting?.observe(usage);
                  },
                }, secret);
              }, start.attempt.accounting?.markDispatched);
            completed = !controller.signal.aborted;
          } else if (adapter) {
            if (useProjectMemory || start.stageLease) beforeChat();
            start.attempt.accounting?.markDispatched();
            for await (const event of adapter.stream({ model, messages: start.context.messages, signal: controller.signal, beforeChat })) {
              if (controller.signal.aborted) throw new CopilotConnectorError('delivery-unknown');
              if (event.type === 'delta') append(event.text);
              else if (event.type === 'usage') {
                stageTokens = event.promptEvalCount + event.evalCount;
                start.attempt.accounting?.observe({
                  usage: { input: event.promptEvalCount, output: event.evalCount, total: event.promptEvalCount + event.evalCount },
                  cost: { kind: 'actual', amount: '0', currency: 'USD' }, latencyMs: event.elapsedMs,
                });
              } else completed = true;
            }
          }
          if (requireWebSearch && !webResult?.searched) {
            throw new BusinessWriteError(502, 'لم يؤكد المزوّد إجراء بحث الويب. لا تعتمد على هذا الرد للأخبار الحية. لم تُعَد المحاولة تلقائيًا.');
          }
          const selected = start.archive ? archiveSelection(selection, start.archive) :
            start.toolResults.length && selection.trim() ? selection : undefined;
          if (start.archive && !selected) throw new BusinessWriteError(422, 'حُجب الملخص لغياب استشهادات صالحة. راجع اقتباسات الأرشيف مباشرة.');
          if (!completed || !(selected || output.trim()) || webSearch && (!webResult || webResult.citations.some(c => c.end > output.length))) {
            throw new CopilotConnectorError('provider-invalid');
          }
          db.transaction(() => {
            beforeChat();
            const final = selected || output;
            start.stageLease?.settle(final.trim(), stageTokens);
            start.journal?.write(start.turn.id, final, 'complete', instructions, webResult);
            if (threadId) refreshWorkspaceThreadActivity(db, start.scope, threadId);
          });
          if (selected) {
            output = selected;
            emit(res, { type: 'delta', text: selected });
          }
          return output;
        } catch (error) {
          if (error instanceof BusinessWriteError || error instanceof CopilotConnectorError) throw error;
          throw new CopilotConnectorError('provider-failure');
        }
      }, value => !value);
      emit(res, { type: 'complete', webResult });
    } catch (error) {
      if (start.stageLease) {
        try { db.transaction(() => start.stageLease!.settle(undefined, stageTokens)); }
        catch { /* A pause/cancellation supersedes this completion. */ }
      }
      try { start.journal?.write(start.turn.id, output, 'interrupted', instructions); }
      catch { /* The durable checkpoint, if one exists, remains available to the owner. */ }
      emit(res, { type: 'interrupted', message: error instanceof BusinessWriteError
        ? error.message : copilotProviderNotice(error) ?? 'تعذّر إكمال الرد من النموذج. يمكنك مراجعة المحاولة وإعادة الإرسال.' });
    } finally {
      res.off('close', stop);
      if (!res.writableEnded) res.end();
    }
  }

  const limit = options.rateLimiter ? [options.rateLimiter] : [];
  router.get('/images', workspaceImages(db, appConfig));
  router.post('/images', ...limit, workspaceImages(db, appConfig));
  router.post('/threads/:id/speech', ...limit, workspaceSpeech(db, appConfig));
  router.post('/threads/:id/review', ...limit, generate);
  router.post('/temporary/review', ...limit, generate);
  router.post('/agent-runs/:stageId/review', ...limit, generate);
  router.post('/threads/:id/generate', ...limit, generate);
  router.post('/agent-runs/:stageId/generate', ...limit, generate);
  router.post('/temporary/generate', ...limit, generate);
  return router;
}
