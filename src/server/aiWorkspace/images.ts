import { createHash, randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { assignedWorkOnly } from '../../shared/assignedWork';
import { aiImagePromptLimit, aiImageReferenceChars } from '../../shared/aiImageModels';
import { findUserRole } from '../../shared/rbac';
import { canOpenScreen } from '../../shared/screens';
import { isCopilotRequestKey } from '../aiBudget';
import { dispatchVaultCopilot } from '../aiCredentialVault';
import { generateImage, isImageReference } from '../aiImageAdapter';
import { hasAiMonetaryBudgets } from '../aiMonetaryBudget';
import { effectiveAiServiceConfig } from '../aiServicePreferences';
import { aiAttemptCostCeiling } from '../aiUsagePricing';
import { recordAuditEntry } from '../businessAudit';
import type { AppConfig } from '../config';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { prepareAiAttemptRuntime, withAiAttemptSettlement } from './attemptGateway';
import { readLocalWorkspacePolicy } from './localSettings';
import { permittedChatRoutes, workspaceRole } from './remoteChat';
import { workspaceActorScope } from './threads';

const fields = {
  prompt: z.string().trim().min(1).max(aiImagePromptLimit),
  aspect: z.enum(['1:1','4:5','9:16']),
  provider: z.enum(['openai','gemini','openrouter']),
  model: z.string().min(1).max(120),
  reference: z.string().max(aiImageReferenceChars).refine(isImageReference).optional(),
};
const command = z.discriminatedUnion('action', [
  z.strictObject({...fields, action:z.literal('review')}),
  z.strictObject({...fields, action:z.literal('generate'), consent:z.literal(true),
    requestKey:z.string().max(64).refine(isCopilotRequestKey), confirmation:z.string().regex(/^[a-f0-9]{64}$/)}),
]);
const changed = () => new BusinessWriteError(409,'تغيّر الطلب أو انتهت المراجعة. راجع الوصف والنموذج مجددًا.');
const denied = () => new BusinessWriteError(403,'نموذج الصور أو مشاركة المرجع غير متاحين لهذا الحساب.');

// Reviewed single-image calls only. Neither the prompt nor either image is persisted.
export function workspaceImages(db:NewsroomDatabase, config:AppConfig):RequestHandler {
  return async (req,res) => {
    if (Object.keys(req.query).length) throw denied();
    function available() {
      const { actor, scope } = workspaceActorScope(db,req,true);
      const service = effectiveAiServiceConfig(db,config,true);
      const policy = readLocalWorkspacePolicy(db,true);
      if (!actor.can('media.view') || !actor.can('media.upload') || assignedWorkOnly(actor.can) ||
        !canOpenScreen('media',findUserRole(actor.user,actor.roles),actor.can,actor.user.role === 'SUPER_ADMIN')) throw denied();
      // An image allowlist narrows existing provider access. A chat model is never substituted for an image model.
      const connections = service.generationEnabled && service.config.aiPersonalUsageSummaryEnabled &&
        policy.capabilities?.temporaryChat !== false
        ? permittedChatRoutes(db,req,actor,undefined,service.config,policy.remote) : [];
      const assistant = service.featureRoutes.assistant;
      const models = (service.featureRoutes.images ?? []).flatMap(({provider,model}) => {
        const pin = connections.find(c => c.route.provider === provider &&
          (assistant === undefined || (assistant?.provider === provider && assistant.model === c.route.model)))?.pin;
        return pin ? [{provider,model,pin,reference:policy.remote?.allowContext === true}] : [];
      });
      return {actor,scope,service,policy,models};
    }
    if (req.method === 'GET' || req.method === 'HEAD') {
      const { models } = db.transaction(available);
      res.json({data:{models:models.map(({provider,model,reference}) => ({provider,model,reference}))}});
      return;
    }
    const parsed = command.safeParse(req.body);
    if (!parsed.success || !req.is('application/json')) throw new BusinessWriteError(400,'راجع وصف الصورة والمقاس والمرجع.');
    const input = parsed.data;
    const {provider,model,prompt,aspect,reference} = input;
    const requestKey = input.action === 'review' ? Date.now()+'.'+randomUUID() : input.requestKey;
    function resolve() {
      const {actor,scope,service,policy,models} = available();
      const route = models.find(m => m.provider === provider && m.model === model);
      if (!route || (reference && !route.reference)) throw denied();
      const now = Date.now();
      const usage = service.config.aiUsage;
      const requiresCap = usage.requireKnownAttemptCost || hasAiMonetaryBudgets(usage.monetaryBudgets);
      const tariff = service.config.aiUsageTextTariffs.find(t => t.provider === provider && t.modelId === model &&
        t.pricedAt <= now && now < t.validUntil);
      const cap = aiAttemptCostCeiling(tariff,now);
      if (requiresCap && (!cap || cap.currency !== 'USD')) throw new BusinessWriteError(503,'يلزم تحديد تكلفة قصوى سارية للصورة بالدولار في إعدادات الذكاء الاصطناعي.');
      const confirmation = createHash('sha256').update(JSON.stringify([scope,actor.sessionId,workspaceRole(actor),
        service.revision,policy.revision,route,requestKey,cap,prompt,aspect,reference])).digest('hex');
      if (input.action === 'generate' && input.confirmation !== confirmation) throw changed();
      return {actor,service,pin:route.pin,review:{confirmation,requestKey,maximum:requiresCap ? cap?.maximum : undefined}};
    }
    if (input.action === 'review') {
      res.json({data:db.transaction(resolve).review});
      return;
    }
    const setup = db.transaction(() => {
      const current = resolve();
      const {actor,service} = current;
      if (Date.now() - Number(requestKey.split('.')[0]) > 120000) throw changed();
      const scope = {stationId:actor.user.stationId ?? null,departmentId:actor.user.departmentId ?? null,feature:'POSTER_IMAGE'};
      const attempt = prepareAiAttemptRuntime(db,service.config,{actorId:actor.user.id,provider,modelId:model,...scope});
      const admission = attempt.take(workspaceRole(actor),{scope,requestKey});
      if (!admission.allowed) {
        if (admission.denial === 'request-repeated' || admission.denial === 'request-expired') throw changed();
        throw new BusinessWriteError(429,'لا تكفي الحصة أو الميزانية المتاحة لإنشاء الصورة.');
      }
      return {...current,attempt};
    });
    const controller = new AbortController();
    res.once('close',() => { if (!res.writableEnded) controller.abort(); });
    const signal = AbortSignal.any([controller.signal,AbortSignal.timeout(150000)]);
    const start = Date.now();
    try {
      const image = await withAiAttemptSettlement(setup.attempt.accounting, async () => {
        const result = dispatchVaultCopilot(db,setup.pin,() => resolve().actor, apiKey => {
          if (signal.aborted || !setup.attempt.canDispatchMonetary()) throw changed();
          recordAuditEntry(db,setup.actor.user,'AI_IMAGE_CONSENT','aiWorkspace',requestKey,'INFO',
            'صورة للجرافيك الآلي · '+provider+' · '+model+(reference?' · بمرجع':' · دون مرجع'),req.ip);
          setup.attempt.accounting?.markDispatched();
          return generateImage({provider,model,apiKey,prompt,aspect,reference,signal});
        });
        if (result.kind !== 'started') throw changed();
        const value = await result.response;
        if (typeof value !== 'string' || !value.startsWith('data:image/')) throw Error();
        setup.attempt.accounting?.observe({latencyMs:Date.now()-start,usage:{},cost:{kind:'unknown'}});
        db.transaction(resolve);
        return value;
      });
      res.json({data:{image}});
    } catch (e) {
      if (e instanceof BusinessWriteError) throw e;
      throw new BusinessWriteError(502,'تعذّر استلام الصورة. تحقق من استهلاك المزوّد قبل طلب صورة جديدة.');
    }
  };
}
