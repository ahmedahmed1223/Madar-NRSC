import { randomUUID } from 'node:crypto';
import express, { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { aiAttemptPoints } from '../shared/aiPoints';
import { isCopilotRequestKey } from './aiBudget';
import {
  dispatchVaultCopilot, getCopilotVaultPin, hasAiVaultSelection,
  lockUnmanagedCopilotCredential, type CopilotVaultPin,
} from './aiCredentialVault';
import { hasAiMonetaryBudgets } from './aiMonetaryBudget';
import { effectiveAiServiceConfig } from './aiServicePreferences';
import { aiAttemptCostCeiling } from './aiUsagePricing';
import { prepareAiAttemptRuntime, prepareLocalAiAttemptRuntime, withAiAttemptSettlement } from './aiWorkspace/attemptGateway';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import { managedGeminiModelId, type AppConfig } from './config';
import { CopilotConnectorError, copilotProviderNotice, copilotResponseError } from './copilotConnectorResult';
import { copilotMeasurement } from './copilotMeasurement';
import type { NewsroomDatabase } from './db';
import { GoogleAiCredentialRejected, googleAiGrant, refreshGoogleAiGrant, type GoogleAiGrant } from './googleAiConnection';
import { logger } from './logger';
import { moduleAllowed } from './moduleAccess';
import { BusinessWriteError } from './postgres/businessCommands';

const MAX_AUDIO_BYTES = 5 * 1024 * 1024;
const VOICE_TIMEOUT_MS = 25_000;
const MAX_TRANSCRIPT_CHARS = 4_000;

const MIME_EXTENSIONS: Readonly<Record<string, string>> = {
  'audio/webm': 'webm',
  'audio/ogg': 'ogg',
  'audio/mpeg': 'mp3',
  'audio/mp3': 'mp3',
  'audio/mp4': 'm4a',
  'audio/m4a': 'm4a',
  'audio/x-m4a': 'm4a',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/aac': 'aac',
  'audio/flac': 'flac',
  'audio/x-flac': 'flac',
};

const CONTAINER_MIME_ALIASES: Readonly<Record<string, string>> = {
  'video/webm': 'audio/webm',
  'video/mp4': 'audio/mp4',
  'video/ogg': 'audio/ogg',
};

const GEMINI_MIME_ALIASES: Readonly<Record<string, string>> = {
  'audio/m4a': 'audio/mp4',
  'audio/x-m4a': 'audio/mp4',
  'audio/x-wav': 'audio/wav',
  'audio/mp3': 'audio/mpeg',
};

const jsonBodySchema = z.strictObject({
  audioBase64: z.string().min(4).max(7_500_000),
  mimeType: z.string().trim().min(1).max(80),
  language: z.enum(['ar', 'en']).default('ar'),
  consentConfirmed: z.boolean().default(false),
  requestKey: z.string().max(65).optional(),
});

type VoiceTarget =
  | { provider: 'openai' | 'gemini'; model: string; consentRequired: true; pin?: CopilotVaultPin; apiKey?: string; googleGrant?: GoogleAiGrant; config: AppConfig }
  | { provider: 'local-whisper'; model: string; consentRequired: false; url: string; config: AppConfig };

function canUseVoice(actor: AuthContext): boolean {
  const station = actor.user.stationId ?? undefined;
  return moduleAllowed(actor, 'editorialAi', station) ||
    moduleAllowed(actor, 'aiWorkspace', station) ||
    moduleAllowed(actor, 'programmeAi', station) ||
    moduleAllowed(actor, 'news', station);
}

function resolveLocalWhisperUrl(): string | null {
  const raw = process.env.MADAR_LOCAL_WHISPER_URL?.trim();
  if (!raw) return null;
  try {
    const parsed = new URL(raw);
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return parsed.toString();
  } catch { /* Invalid local whisper URL is treated as disabled. */ }
  return null;
}

function resolveVoiceTarget(db: NewsroomDatabase, effective: ReturnType<typeof effectiveAiServiceConfig>, actor: AuthContext): { target: VoiceTarget | null; reason?: string } {
  if (!effective.generationEnabled) {
    return { target: null, reason: 'أوقف مسؤول النظام التوليد في إعدادات الذكاء الاصطناعي.' };
  }
  if (!canUseVoice(actor)) {
    return { target: null, reason: 'وحدة الذكاء الاصطناعي أو الأخبار غير مفعّلة لنطاق حسابك.' };
  }

  const candidates: VoiceTarget[] = [];
  const pinRoute = effective.featureRoutes.transcription;
  if (pinRoute === null) return { target: null, reason: 'أوقفت الإدارة تفريغ الصوت على الخادم.' };
  const orderedProviders: readonly ('openai' | 'gemini')[] =
    effective.config.defaultAiProvider === 'gemini' ? ['gemini', 'openai'] : ['openai', 'gemini'];

  for (const provider of orderedProviders) {
    if (pinRoute && pinRoute.provider !== provider) continue;
    if (!effective.config.aiProviderEnabled[provider]) continue;
    const configuredProfile = effective.config.aiCopilotVaultProfiles[provider];
    const pin = getCopilotVaultPin(db, provider, configuredProfile, 'newsroom') ??
      getCopilotVaultPin(db, provider, configuredProfile, 'programmes');
    const managed = hasAiVaultSelection(db, provider, 'copilot');
    const model = provider === 'openai'
      ? 'whisper-1'
      : (managedGeminiModelId(pinRoute?.model ?? effective.config.gemini.model) || 'gemini-2.5-flash');
    if (pin) {
      candidates.push({ provider, model, consentRequired: true, pin, config: effective.config });
    } else if (!managed && !configuredProfile && effective.config[provider].apiKey) {
      candidates.push({ provider, model, consentRequired: true, apiKey: effective.config[provider].apiKey, config: effective.config });
    }
  }

  if (effective.config.aiProviderEnabled.gemini && (!pinRoute || pinRoute.provider === 'gemini')) {
    const grant = googleAiGrant(db, effective.config, actor.user.id);
    if (grant && (!pinRoute || managedGeminiModelId(grant.saved.model) === managedGeminiModelId(pinRoute.model))) {
      candidates.push({
        provider: 'gemini',
        model: managedGeminiModelId(grant.saved.model) || 'gemini-2.5-flash',
        consentRequired: true,
        googleGrant: grant,
        config: effective.config,
      });
    }
  }

  if (candidates.length > 0) {
    const hasMonetaryBound = effective.config.aiUsage.requireKnownAttemptCost ||
      hasAiMonetaryBudgets(effective.config.aiUsage.monetaryBudgets);
    if (hasMonetaryBound) {
      const now = Date.now();
      const priced = candidates.find(candidate => {
        if (candidate.provider === 'local-whisper') return true;
        const tariff = effective.config.aiUsageTextTariffs.find(rate =>
          rate.provider === candidate.provider &&
          rate.modelId === candidate.model &&
          rate.pricedAt <= now &&
          rate.validUntil > now,
        );
        return Boolean(aiAttemptCostCeiling(tariff, now));
      });
      if (priced) return { target: priced };
    }
    return { target: candidates[0]! };
  }

  const localUrl = resolveLocalWhisperUrl();
  if (localUrl && (!pinRoute || pinRoute.provider === 'local-whisper')) {
    return {
      target: { provider: 'local-whisper', model: 'whisper-local', consentRequired: false, url: localUrl, config: effective.config },
    };
  }
  return {
    target: null,
    reason: pinRoute ? 'مسار تفريغ الصوت المحدد غير متاح. راجع إعدادات المزوّد والنموذج.'
      : 'لم يُهيّأ مزوّد يدعم الإملاء السحابي (OpenAI أو Gemini أو حساب Google) في إعدادات الذكاء الاصطناعي.',
  };
}

function normalizeMime(raw: string): string {
  const base = raw.split(';')[0]!.trim().toLowerCase();
  return CONTAINER_MIME_ALIASES[base] ?? base;
}

function geminiAudioMime(mimeType: string): string {
  return GEMINI_MIME_ALIASES[mimeType] ?? mimeType;
}

function parseVoiceInput(req: Request): {
  audioBuffer: Buffer;
  mimeType: string;
  language: 'ar' | 'en';
  consentConfirmed: boolean;
  requestKey: string;
} {
  if (Buffer.isBuffer(req.body)) {
    const mimeType = normalizeMime(String(req.headers['x-voice-mime'] || req.headers['content-type'] || ''));
    const language = req.headers['x-voice-language'] === 'en' ? 'en' : 'ar';
    const consentConfirmed = req.headers['x-voice-consent'] === 'true' || req.headers['x-voice-consent'] === '1';
    const headerKey = typeof req.headers['x-voice-request-key'] === 'string' ? req.headers['x-voice-request-key'] : '';
    const requestKey = isCopilotRequestKey(headerKey) ? headerKey : `${Date.now()}.${randomUUID()}`;
    return { audioBuffer: req.body, mimeType, language, consentConfirmed, requestKey };
  }
  const parsed = jsonBodySchema.safeParse(req.body);
  if (!parsed.success) throw new BusinessWriteError(400, 'بيانات التسجيل الصوتي غير صالحة.');
  const stripped = parsed.data.audioBase64.replace(/^data:[^;]+;base64,/i, '').replace(/\s+/g, '');
  const audioBuffer = Buffer.from(stripped, 'base64');
  const mimeType = normalizeMime(parsed.data.mimeType);
  const requestKey = parsed.data.requestKey && isCopilotRequestKey(parsed.data.requestKey)
    ? parsed.data.requestKey
    : `${Date.now()}.${randomUUID()}`;
  return {
    audioBuffer,
    mimeType,
    language: parsed.data.language,
    consentConfirmed: parsed.data.consentConfirmed,
    requestKey,
  };
}

async function transcribeOpenAi(
  secret: string,
  audioBuffer: Buffer,
  mimeType: string,
  language: 'ar' | 'en',
  signal: AbortSignal,
): Promise<string> {
  const ext = MIME_EXTENSIONS[mimeType] ?? 'webm';
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), `recording.${ext}`);
  form.append('model', 'whisper-1');
  form.append('language', language);
  const response = await fetch('https://api.openai.com/v1/audio/transcriptions', {
    method: 'POST',
    signal,
    headers: { Authorization: `Bearer ${secret}` },
    body: form,
  });
  if (!response.ok) throw await copilotResponseError(response.status, response.body);
  const data = await response.json() as { text?: unknown };
  const text = typeof data.text === 'string' ? data.text.trim().slice(0, MAX_TRANSCRIPT_CHARS) : '';
  if (!text) throw new CopilotConnectorError('provider-invalid');
  return text;
}

async function transcribeGemini(
  secret: string,
  model: string,
  audioBuffer: Buffer,
  mimeType: string,
  language: 'ar' | 'en',
  signal: AbortSignal,
  projectId?: string,
): Promise<{ text: string; usageMetadata?: unknown }> {
  const id = managedGeminiModelId(model);
  if (!id) throw new CopilotConnectorError('provider-invalid');
  const prompt = language === 'en'
    ? 'Transcribe this audio accurately in English. Return only the plain transcript.'
    : 'فرّغ هذا التسجيل الصوتي بدقة باللغة العربية. أعد نص التفريغ فقط دون أي إضافات.';
  const url = projectId
    ? `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(projectId)}/locations/global/publishers/google/models/${id}:generateContent`
    : `https://generativelanguage.googleapis.com/v1beta/models/${id}:generateContent`;
  const headers: Record<string, string> = projectId
    ? { 'Content-Type': 'application/json', Authorization: `Bearer ${secret}` }
    : { 'Content-Type': 'application/json', 'x-goog-api-key': secret };
  const response = await fetch(url, {
    method: 'POST',
    signal,
    headers,
    body: JSON.stringify({
      contents: [{
        role: 'user',
        parts: [
          { text: prompt },
          { inlineData: { mimeType: geminiAudioMime(mimeType), data: audioBuffer.toString('base64') } },
        ],
      }],
      generationConfig: { temperature: 0 },
    }),
  });
  if (!response.ok) throw await copilotResponseError(response.status, response.body);
  const data = await response.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown; thought?: unknown }> } }>;
    usageMetadata?: unknown;
  };
  const parts = data.candidates?.[0]?.content?.parts ?? [];
  const rawText = parts
    .filter((part): part is { text: string; thought?: unknown } =>
      !!part && typeof part.text === 'string' && part.thought !== true)
    .map(part => part.text)
    .join(' ')
    .trim();
  const text = rawText.slice(0, MAX_TRANSCRIPT_CHARS);
  if (!text) throw new CopilotConnectorError('provider-invalid');
  return { text, usageMetadata: data.usageMetadata };
}

async function transcribeLocalWhisper(
  url: string,
  audioBuffer: Buffer,
  mimeType: string,
  language: 'ar' | 'en',
  signal: AbortSignal,
): Promise<string> {
  const ext = MIME_EXTENSIONS[mimeType] ?? 'webm';
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(audioBuffer)], { type: mimeType }), `recording.${ext}`);
  form.append('language', language);
  const response = await fetch(url, { method: 'POST', signal, body: form });
  if (!response.ok) throw new CopilotConnectorError('provider-failure');
  const data = await response.json() as { text?: unknown };
  const text = typeof data.text === 'string' ? data.text.trim().slice(0, MAX_TRANSCRIPT_CHARS) : '';
  if (!text) throw new CopilotConnectorError('provider-invalid');
  return text;
}

export function aiVoiceRouter(db: NewsroomDatabase, baseConfig: AppConfig, rateLimiter: RequestHandler): Router {
  const router = Router();
  router.use(requireAuth, (_req, res, next) => {
    res.setHeader('Cache-Control', 'private, no-store');
    next();
  });

  router.get('/status', (req, res) => {
    const data = db.transaction(() => {
      const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId });
      if (!actor) throw new BusinessWriteError(401, 'الجلسة غير صالحة.');
      const resolved = resolveVoiceTarget(db, effectiveAiServiceConfig(db, baseConfig), actor);
      return {
        available: resolved.target !== null,
        provider: resolved.target?.provider ?? null,
        maxBytes: MAX_AUDIO_BYTES,
        consentRequired: resolved.target?.consentRequired ?? false,
        ...(resolved.target ? {} : { reason: resolved.reason }),
      };
    });
    res.json({ success: true, data });
  });

  router.post(
    '/transcribe',
    rateLimiter,
    express.raw({ type: ['audio/*', 'video/webm', 'video/mp4', 'video/ogg', 'application/octet-stream'], limit: '6mb' }),
    async (req, res, next) => {
      let logProvider: string | undefined;
      let logMimeType: string | undefined;
      try {
        const { audioBuffer, mimeType, language, consentConfirmed, requestKey } = parseVoiceInput(req);
        logMimeType = mimeType;
        if (!MIME_EXTENSIONS[mimeType]) {
          throw new BusinessWriteError(400, 'صيغة الملف الصوتي غير مدعومة.', 'AI_VOICE_UNSUPPORTED_MIME');
        }
        if (audioBuffer.length === 0) {
          throw new BusinessWriteError(400, 'التسجيل الصوتي فارغ.');
        }
        if (audioBuffer.length > MAX_AUDIO_BYTES) {
          throw new BusinessWriteError(413, 'حجم التسجيل الصوتي يتجاوز الحد الأقصى (5 ميجابايت).', 'TOO_LARGE');
        }

        const setup = db.transaction(() => {
          const actor = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
          if (!actor) throw new BusinessWriteError(401, 'انتهت الجلسة أو تغيّرت الصلاحية.');
          const service = effectiveAiServiceConfig(db, baseConfig, true);
          const resolved = resolveVoiceTarget(db, service, actor);
          if (!resolved.target) throw new BusinessWriteError(503, resolved.reason || 'خدمة التفريغ الصوتي غير مفعّلة على الخادم.', 'AI_VOICE_UNAVAILABLE');
          const target = resolved.target;
          if (target.consentRequired && !consentConfirmed) {
            throw new BusinessWriteError(400, 'يتطلب الإملاء السحابي تأكيد موافقتك قبل إرسال الصوت.', 'AI_VOICE_CONSENT_REQUIRED');
          }
          const identity = {
            actorId: actor.user.id,
            stationId: actor.user.stationId ?? null,
            departmentId: actor.user.departmentId ?? null,
            provider: target.provider === 'local-whisper' ? ('ollama' as const) : target.provider,
            modelId: target.model,
            feature: 'VOICE_TRANSCRIBE',
          };
          const attempt = target.provider === 'local-whisper'
            ? prepareLocalAiAttemptRuntime(db, target.config, identity)
            : prepareAiAttemptRuntime(db, target.config, identity);
          const count = attempt.take(actor.user.role, {
            requestKey,
            scope: { stationId: actor.user.stationId, departmentId: actor.user.departmentId, feature: 'VOICE_TRANSCRIBE' },
            reauthorize: () => {
              const fresh = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
              return fresh && canUseVoice(fresh) ? fresh.user.role : undefined;
            },
          });
          if (!count.allowed) {
            if (count.denial === 'request-expired' || count.denial === 'request-repeated') {
              throw new BusinessWriteError(409, 'تم استهلاك معرّف الطلب الصوتي مسبقًا. أعد التسجيل.');
            }
            if (count.denial === 'access-changed') throw new BusinessWriteError(409, 'تغيّرت صلاحيات الحساب.');
            if (count.denial === 'points-exhausted') throw new BusinessWriteError(429,
              `لا تكفي نقاطك لتفريغ التسجيل. تحتاج إلى ${aiAttemptPoints('VOICE_TRANSCRIBE')} نقاط.`, 'AI_POINTS_BUDGET');
            if (count.budget.blocked === 'unverified-cost' || count.budget.blocked === 'unverified-ledger') {
              throw new BusinessWriteError(503, 'تعذّر التحقق من تكلفة أو رصيد التفريغ الصوتي.');
            }
            throw new BusinessWriteError(429, 'تم بلوغ الحد المسموح لطلبات التفريغ الصوتي.');
          }
          return { actor, target, attempt, revision: service.revision };
        });
        logProvider = setup.target.provider;

        const authorizeActor = (): AuthContext | undefined => {
          const fresh = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
          if (effectiveAiServiceConfig(db, baseConfig, true).revision !== setup.revision) return;
          return fresh && fresh.user.stationId === setup.actor.user.stationId &&
            fresh.user.departmentId === setup.actor.user.departmentId && fresh.user.role === setup.actor.user.role &&
            canUseVoice(fresh) ? fresh : undefined;
        };

        const controller = new AbortController();
        res.once('close', () => { if (!res.writableEnded) controller.abort(); });
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(VOICE_TIMEOUT_MS)]);
        const startedAt = Date.now();

        const invokeWithSecret = async (secret: string): Promise<{ text: string; usageMetadata?: unknown }> => {
          if (setup.target.provider === 'openai') {
            return { text: await transcribeOpenAi(secret, audioBuffer, mimeType, language, signal) };
          }
          if (setup.target.provider === 'gemini') {
            return transcribeGemini(secret, setup.target.model, audioBuffer, mimeType, language, signal);
          }
          throw new CopilotConnectorError('provider-invalid');
        };

        const text = await withAiAttemptSettlement(setup.attempt.accounting, async () => {
          let transcript: string;
          if (setup.target.provider === 'local-whisper') {
            const url = setup.target.url;
            db.transaction(() => {
              if (!authorizeActor()) throw new BusinessWriteError(409, 'تغيّرت صلاحية الجلسة.');
              setup.attempt.accounting?.markDispatched();
            });
            transcript = await transcribeLocalWhisper(url, audioBuffer, mimeType, language, signal);
            setup.attempt.accounting?.observe({
              usage: {},
              cost: { kind: 'actual', amount: '0', currency: 'USD' },
              latencyMs: Date.now() - startedAt,
            });
          } else if (setup.target.pin) {
            let blockedByCost = false;
            const outcome = dispatchVaultCopilot(db, setup.target.pin, authorizeActor, secret => {
              if (!setup.attempt.canDispatchMonetary()) {
                blockedByCost = true;
                throw new BusinessWriteError(503, 'تعذّر ضمان سقف التكلفة للتفريغ الصوتي.');
              }
              setup.attempt.accounting?.markDispatched();
              return invokeWithSecret(secret);
            });
            if (blockedByCost) throw new BusinessWriteError(503, 'تعذّر ضمان سقف التكلفة للتفريغ الصوتي.');
            if (outcome.kind === 'forbidden') throw new BusinessWriteError(403, 'لم تعد صلاحية التفريغ متاحة.');
            if (outcome.kind === 'stale' || outcome.kind === 'unavailable') {
              throw new BusinessWriteError(409, 'تغيّر مرجع المزوّد أثناء الطلب.');
            }
            const resolved = await outcome.response;
            const payload = resolved && typeof resolved === 'object'
              ? (resolved as { text?: unknown; usageMetadata?: unknown })
              : null;
            if (!payload || typeof payload.text !== 'string') throw new CopilotConnectorError('provider-invalid');
            transcript = payload.text;
            setup.attempt.accounting?.observe(
              setup.target.provider === 'gemini'
                ? copilotMeasurement('gemini', payload.usageMetadata, Date.now() - startedAt)
                : { usage: {}, cost: { kind: 'unknown' }, latencyMs: Date.now() - startedAt },
            );
          } else if (setup.target.googleGrant) {
            const grant = setup.target.googleGrant;
            let token: string;
            try {
              token = await refreshGoogleAiGrant(db, setup.target.config, setup.actor.user.id, grant);
            } catch (err) {
              if (err instanceof GoogleAiCredentialRejected) {
                throw new BusinessWriteError(409, 'أعد ربط حساب Google من مركز المساعد.', 'AI_GOOGLE_RECONNECT');
              }
              throw err;
            }
            db.transaction(() => {
              if (!authorizeActor()) throw new BusinessWriteError(409, 'تغيّرت صلاحيات الجلسة.');
              const current = googleAiGrant(db, setup.target.config, setup.actor.user.id, true);
              if (!current || current.saved.credentialRevision !== grant.saved.credentialRevision || current.linked.id !== grant.linked.id) {
                throw new BusinessWriteError(409, 'تغيّر ربط حساب Google.');
              }
              if (!setup.attempt.canDispatchMonetary()) throw new BusinessWriteError(503, 'تعذّر ضمان سقف التكلفة للتفريغ الصوتي.');
              setup.attempt.accounting?.markDispatched();
            });
            const resolved = await transcribeGemini(
              token, setup.target.model, audioBuffer, mimeType, language, signal, grant.saved.projectId,
            );
            transcript = resolved.text;
            setup.attempt.accounting?.observe(
              copilotMeasurement('gemini', resolved.usageMetadata, Date.now() - startedAt),
            );
          } else {
            const apiKey = setup.target.apiKey;
            const provider = setup.target.provider;
            if (!apiKey) throw new BusinessWriteError(503, 'خدمة التفريغ الصوتي غير متاحة.');
            db.transaction(() => {
              if (!authorizeActor()) throw new BusinessWriteError(409, 'تغيّرت صلاحيات الجلسة.');
              if (!lockUnmanagedCopilotCredential(db, provider)) throw new BusinessWriteError(409, 'تغيّر مرجع المزوّد.');
              if (!setup.attempt.canDispatchMonetary()) throw new BusinessWriteError(503, 'تعذّر ضمان سقف التكلفة.');
              setup.attempt.accounting?.markDispatched();
            });
            const resolved = await invokeWithSecret(apiKey);
            transcript = resolved.text;
            setup.attempt.accounting?.observe(
              setup.target.provider === 'gemini'
                ? copilotMeasurement('gemini', resolved.usageMetadata, Date.now() - startedAt)
                : { usage: {}, cost: { kind: 'unknown' }, latencyMs: Date.now() - startedAt },
            );
          }

          db.transaction(() => {
            recordAuditEntry(
              db,
              setup.actor.user,
              'AI_VOICE_TRANSCRIBE',
              'aiVoice',
              requestKey,
              'INFO',
              `provider=${setup.target.provider} bytes=${audioBuffer.length} lang=${language}`,
              req.ip,
            );
          });
          return transcript;
        }, value => !value.trim());

        res.json({
          success: true,
          data: { text, provider: setup.target.provider, language },
        });
      } catch (err) {
        logger.warn('AI voice transcription failed', {
          provider: logProvider,
          mimeType: logMimeType,
          classification: err instanceof CopilotConnectorError ? err.classification : undefined,
          status: err instanceof BusinessWriteError ? err.status : undefined,
        });
        if (err instanceof CopilotConnectorError) {
          next(new BusinessWriteError(502, copilotProviderNotice(err) ?? 'تعذّر التفريغ الصوتي عبر المزوّد. حاول مجددًا.', 'AI_VOICE_PROVIDER_ERROR'));
          return;
        }
        next(err);
      }
    },
  );

  return router;
}
