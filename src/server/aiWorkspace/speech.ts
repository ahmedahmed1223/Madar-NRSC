import { createHash, randomUUID } from 'node:crypto';
import type { RequestHandler } from 'express';
import { z } from 'zod';
import { aiWorkspaceThreadId } from '../../shared/aiWorkspace';
import { isCopilotRequestKey } from '../aiBudget';
import { dispatchVaultCopilot } from '../aiCredentialVault';
import { hasAiMonetaryBudgets } from '../aiMonetaryBudget';
import { effectiveAiServiceConfig } from '../aiServicePreferences';
import { aiAttemptCostCeiling } from '../aiUsagePricing';
import { recordAuditEntry } from '../businessAudit';
import type { AppConfig } from '../config';
import { CopilotConnectorError, copilotHttpError } from '../copilotConnectorResult';
import type { NewsroomDatabase } from '../db';
import { BusinessWriteError } from '../postgres/businessCommands';
import { prepareAiAttemptRuntime, withAiAttemptSettlement } from './attemptGateway';
import { readLocalWorkspacePolicy } from './localSettings';
import { permittedChatRoutes, workspaceRole } from './remoteChat';
import { requireActiveWorkspaceThread, workspaceActorScope } from './threads';
import { workspaceTurnJournal } from './turnJournal';

const model = 'gpt-4o-mini-tts';
const voice = 'coral';
const maxBytes = 4 * 1024 * 1024;
const turnId = z.string().regex(/^ai-turn-[a-f0-9]{64}$/);
const command = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('review'), turnId }),
  z.strictObject({ action: z.literal('speak'), turnId, consent: z.literal(true),
    requestKey: z.string().max(64).refine(isCopilotRequestKey), confirmation: z.string().regex(/^[a-f0-9]{64}$/) }),
]);
const changed = () => new BusinessWriteError(409, 'انتهت المراجعة أو تغيّر الرد أو الإذن. راجع النص مجددًا.');

type SpeechService = ReturnType<typeof effectiveAiServiceConfig>;
type SpeechPolicy = ReturnType<typeof readLocalWorkspacePolicy>;

function speechEnabled(service: SpeechService, policy: SpeechPolicy) {
  const route = service.featureRoutes.assistant;
  return service.generationEnabled && service.config.aiPersonalUsageSummaryEnabled &&
    service.featureRoutes.speech === model && service.config.aiProviderEnabled.openai &&
    (policy.remote?.allowContext || policy.remote?.allowHistoryOnly) && policy.capabilities?.history !== false &&
    (route === undefined || route?.provider === 'openai');
}

function speechCeiling(config: AppConfig, now: number) {
  if (!hasAiMonetaryBudgets({ USD: config.aiUsage.monetaryBudgets.USD })) return;
  const tariff = config.aiUsageTextTariffs.find(item => item.modelId === model && item.provider === 'openai' &&
    item.pricedAt <= now && now < item.validUntil);
  const cap = aiAttemptCostCeiling(tariff, now);
  return cap?.currency === 'USD' ? cap : undefined;
}

export function canOfferWorkspaceSpeech(service: SpeechService, policy: SpeechPolicy, connections: ReturnType<typeof permittedChatRoutes>) {
  return speechEnabled(service, policy) &&
    connections.some(({ route, pin }) => route.provider === 'openai' && pin?.scope === 'newsroom') &&
    !!speechCeiling(service.config, Date.now());
}

async function synthesize(secret: string, input: string, signal: AbortSignal) {
  const invalid = () => new CopilotConnectorError('provider-invalid');
  const res = await fetch('https://api.openai.com/v1/audio/speech', {
    method: 'POST', signal, redirect: 'error', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + secret, 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, voice, input, response_format: 'mp3' }),
  });
  if (!res.ok || !res.body || !/^audio\/(mpeg|mp3)(;|$)/i.test(res.headers.get('content-type') ?? '') ||
      Number(res.headers.get('content-length')) > maxBytes) {
    await res.body?.cancel().catch(() => {});
    throw copilotHttpError(res.status);
  }
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      total += value.length;
      if (total > maxBytes) throw invalid();
      chunks.push(value);
    }
  } finally { await reader.cancel().catch(() => {}); }
  const audio = Buffer.concat(chunks);
  if (audio.length < 64 || audio.includes(secret) || !(audio.subarray(0, 3).equals(Buffer.from('ID3')) ||
    (audio[0] === 0xff && (audio[1] & 0xe0) === 0xe0))) throw invalid();
  return audio;
}

/** Only replay an authorized, completed OpenAI reply. Never accept arbitrary source text, a URL or a client price. */
export function workspaceSpeech(db: NewsroomDatabase, config: AppConfig): RequestHandler {
  return async (req, res) => {
    const input = command.safeParse(req.body);
    const threadId = aiWorkspaceThreadId.safeParse(req.params.id);
    if (!input.success || !threadId.success || Object.keys(req.query).length || !req.is('application/json')) {
      throw new BusinessWriteError(400, 'حدد ردًا محفوظًا وراجع النص قبل تأكيد الإرسال.');
    }
    const action = input.data;
    const requestKey = action.action === 'review' ? Date.now() + '.' + randomUUID() : action.requestKey;
    const resolve = () => {
      const { actor, scope } = workspaceActorScope(db, req, true);
      const service = effectiveAiServiceConfig(db, config, true);
      const policy = readLocalWorkspacePolicy(db, true);
      const remote = policy.remote;
      const route = service.featureRoutes.assistant;
      if (!speechEnabled(service, policy)) {
        throw new BusinessWriteError(403, 'القراءة السحابية غير مفعلة لهذا الحساب.');
      }
      const thread = requireActiveWorkspaceThread(db, scope, threadId.data, true);
      const turn = workspaceTurnJournal(db, scope, thread.id).list().find(item => item.id === action.turnId);
      if (thread.forkedFrom || turn?.state !== 'complete' || turn.provider !== 'openai' || !turn.output.trim() ||
        turn.output.length > 2000 || route && route.model !== turn.model) {
        throw new BusinessWriteError(400, 'اختر رد OpenAI مكتملًا حتى 2000 حرف في محادثة شخصية أصلية.');
      }
      const pin = permittedChatRoutes(db, req, actor, undefined, service.config, remote)
        .find(item => item.route.provider === 'openai' && item.route.model === turn.model)?.pin;
      if (!pin || pin.scope !== 'newsroom') throw new BusinessWriteError(403, 'لا يوجد اتصال مسموح عبر خزنة الأخبار لهذا الرد.');
      const now = Date.now();
      const cap = speechCeiling(service.config, now);
      if (!cap) {
        throw new BusinessWriteError(503, 'تتطلب القراءة السحابية ميزانية بالدولار وتعرفة سارية بسقف لكل طلب.');
      }
      const confirmation = createHash('sha256').update(JSON.stringify([actor.sessionId, scope, requestKey, service.revision,
        policy.revision, workspaceRole(actor), pin, cap, model, voice, thread.id, turn.id, turn.output])).digest('hex');
      if (action.action === 'speak' && (confirmation !== action.confirmation || now - Number(requestKey.slice(0, 13)) > 120000)) throw changed();
      return { actor, service, pin, review: { requestKey, confirmation, model, voice, text: turn.output, maximum: cap.maximum } };
    };
    if (action.action === 'review') {
      res.json({ data: db.transaction(resolve).review });
      return;
    }
    const setup = db.transaction(() => {
      const current = resolve();
      const { actor } = current;
      const scope = { stationId: actor.user.stationId ?? null, departmentId: actor.user.departmentId ?? null, feature: 'VOICE_SPEECH' };
      const attempt = prepareAiAttemptRuntime(db, current.service.config, {
        actorId: actor.user.id, provider: 'openai', modelId: model, ...scope,
      });
      const count = attempt.take(workspaceRole(actor), { scope, requestKey });
      if (!count.allowed) {
        if (count.denial === 'request-repeated' || count.denial === 'request-expired') throw changed();
        if (count.budget.blocked) throw new BusinessWriteError(503, 'تعذر تأكيد الرصيد أو التكلفة.');
        throw new BusinessWriteError(429, 'تجاوز الطلب الحصة أو سقف الميزانية المتاحة.');
      }
      return { ...current, attempt };
    });
    const controller = new AbortController();
    res.once('close', () => { if (!res.writableEnded) controller.abort(); });
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30000)]);
    const startedAt = Date.now();
    try {
      const audio = await withAiAttemptSettlement(setup.attempt.accounting, async () => {
        const started = dispatchVaultCopilot(db, setup.pin, () => resolve().actor, secret => {
          if (signal.aborted || !setup.attempt.canDispatchMonetary()) throw changed();
          recordAuditEntry(db, setup.actor.user, 'AI_SPEECH_CONSENT', 'aiWorkspace', requestKey,
            'INFO', 'موافقة على قراءة الرد بصوت اصطناعي · OpenAI · ' + model + ' · ' + voice, req.ip);
          setup.attempt.accounting?.markDispatched();
          return synthesize(secret, setup.review.text, signal);
        });
        if (started.kind !== 'started') throw changed();
        let value: unknown;
        try { value = await started.response; } catch (error) {
          throw error instanceof CopilotConnectorError ? error : new CopilotConnectorError('delivery-unknown');
        }
        if (!Buffer.isBuffer(value)) throw new CopilotConnectorError('provider-invalid');
        setup.attempt.accounting?.observe({ latencyMs: Date.now() - startedAt, usage: {}, cost: { kind: 'unknown' } });
        db.transaction(resolve);
        return value;
      });
      res.set('X-Content-Type-Options', 'nosniff').type('audio/mpeg').send(audio);
    } catch (error) {
      if (error instanceof BusinessWriteError) throw error;
      throw new BusinessWriteError(502, 'تعذّر استلام الصوت. راجع رصيدك قبل طلب قراءة جديدة.');
    }
  };
}
