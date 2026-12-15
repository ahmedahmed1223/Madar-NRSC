import { randomUUID } from 'node:crypto';
import express, { Router, type Request, type RequestHandler } from 'express';
import { z } from 'zod';
import { isCopilotRequestKey } from './aiBudget';
import {
  dispatchVaultCopilot, getCopilotVaultPin, hasAiVaultSelection,
  lockUnmanagedCopilotCredential, type CopilotVaultPin,
} from './aiCredentialVault';
import { effectiveAiServiceConfig } from './aiServicePreferences';
import { prepareAiAttemptRuntime, prepareLocalAiAttemptRuntime, withAiAttemptSettlement } from './aiWorkspace/attemptGateway';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { recordAuditEntry } from './businessAudit';
import type { AppConfig } from './config';
import { CopilotConnectorError, copilotProviderNotice, copilotResponseError } from './copilotConnectorResult';
import type { NewsroomDatabase } from './db';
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
};

const jsonBodySchema = z.strictObject({
  audioBase64: z.string().min(4).max(7_500_000),
  mimeType: z.string().trim().min(1).max(80),
  language: z.enum(['ar', 'en']).default('ar'),
  consentConfirmed: z.boolean().default(false),
  requestKey: z.string().max(65).optional(),
});

type VoiceTarget =
  | { provider: 'openai' | 'gemini'; model: string; consentRequired: true; pin?: CopilotVaultPin; apiKey?: string; config: AppConfig }
  | { provider: 'local-whisper'; model: string; consentRequired: false; url: string; config: AppConfig };

function canUseVoice(actor: AuthContext): boolean {
  const station = actor.user.stationId ?? undefined;
  return moduleAllowed(actor, 'editorialAi', station) ||
    moduleAllowed(actor, 'aiWorkspace', station) ||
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

function resolveVoiceTarget(db: NewsroomDatabase, baseConfig: AppConfig, actor: AuthContext): VoiceTarget | null {
  const effective = effectiveAiServiceConfig(db, baseConfig, false);
  if (!effective.generationEnabled || !canUseVoice(actor)) return null;

  for (const provider of ['openai', 'gemini'] as const) {
    if (!effective.config.aiProviderEnabled[provider]) continue;
    const configuredProfile = effective.config.aiCopilotVaultProfiles[provider];
    const pin = getCopilotVaultPin(db, provider, configuredProfile, 'newsroom');
    const managed = hasAiVaultSelection(db, provider, 'copilot');
    const model = provider === 'openai' ? 'whisper-1' : effective.config.gemini.model;
    if (pin) return { provider, model, consentRequired: true, pin, config: effective.config };
    if (!managed && !configuredProfile && effective.config[provider].apiKey) {
      return { provider, model, consentRequired: true, apiKey: effective.config[provider].apiKey, config: effective.config };
    }
  }

  const localUrl = resolveLocalWhisperUrl();
  if (localUrl) {
    return { provider: 'local-whisper', model: 'whisper-local', consentRequired: false, url: localUrl, config: effective.config };
  }
  return null;
}

function normalizeMime(raw: string): string {
  return raw.split(';')[0]!.trim().toLowerCase();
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
): Promise<string> {
  const prompt = language === 'en'
    ? 'Transcribe this audio accurately in English. Return only the plain transcript.'
    : 'فرّغ هذا التسجيل الصوتي بدقة باللغة العربية. أعد نص التفريغ فقط دون أي إضافات.';
  const response = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
    {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': secret },
      body: JSON.stringify({
        contents: [{
          parts: [
            { text: prompt },
            { inlineData: { mimeType, data: audioBuffer.toString('base64') } },
          ],
        }],
        generationConfig: { temperature: 0 },
      }),
    },
  );
  if (!response.ok) throw await copilotResponseError(response.status, response.body);
  const data = await response.json() as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: unknown }> } }>;
  };
  const rawText = data.candidates?.[0]?.content?.parts?.map(part => (typeof part.text === 'string' ? part.text : '')).join(' ').trim() ?? '';
  const text = rawText.slice(0, MAX_TRANSCRIPT_CHARS);
  if (!text) throw new CopilotConnectorError('provider-invalid');
  return text;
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
      const target = resolveVoiceTarget(db, baseConfig, actor);
      return {
        available: target !== null,
        provider: target?.provider ?? null,
        maxBytes: MAX_AUDIO_BYTES,
        consentRequired: target?.consentRequired ?? false,
      };
    });
    res.json({ success: true, data });
  });

  router.post(
    '/transcribe',
    rateLimiter,
    express.raw({ type: ['audio/*', 'application/octet-stream'], limit: '5mb' }),
    async (req, res, next) => {
      try {
        const { audioBuffer, mimeType, language, consentConfirmed, requestKey } = parseVoiceInput(req);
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
          const target = resolveVoiceTarget(db, baseConfig, actor);
          if (!target) throw new BusinessWriteError(503, 'خدمة التفريغ الصوتي غير مفعّلة على الخادم.', 'AI_VOICE_UNAVAILABLE');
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
            if (count.budget.blocked === 'unverified-cost' || count.budget.blocked === 'unverified-ledger') {
              throw new BusinessWriteError(503, 'تعذّر التحقق من تكلفة أو رصيد التفريغ الصوتي.');
            }
            throw new BusinessWriteError(429, 'تم بلوغ الحد المسموح لطلبات التفريغ الصوتي.');
          }
          return { actor, target, attempt };
        });

        const authorizeActor = (): AuthContext | undefined => {
          const fresh = currentBusinessActor(db, { userId: req.auth!.user.id, sessionId: req.auth!.sessionId }, true);
          return fresh && fresh.user.stationId === setup.actor.user.stationId && canUseVoice(fresh) ? fresh : undefined;
        };

        const controller = new AbortController();
        res.once('close', () => controller.abort());
        const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(VOICE_TIMEOUT_MS)]);
        const startedAt = Date.now();

        const invokeWithSecret = (secret: string) =>
          setup.target.provider === 'openai'
            ? transcribeOpenAi(secret, audioBuffer, mimeType, language, signal)
            : setup.target.provider === 'gemini'
              ? transcribeGemini(secret, setup.target.model, audioBuffer, mimeType, language, signal)
              : Promise.reject(new CopilotConnectorError('provider-invalid'));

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
            if (typeof resolved !== 'string') throw new CopilotConnectorError('provider-invalid');
            transcript = resolved;
            setup.attempt.accounting?.observe({
              usage: {},
              cost: { kind: 'unknown' },
              latencyMs: Date.now() - startedAt,
            });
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
            transcript = await invokeWithSecret(apiKey);
            setup.attempt.accounting?.observe({
              usage: {},
              cost: { kind: 'unknown' },
              latencyMs: Date.now() - startedAt,
            });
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
