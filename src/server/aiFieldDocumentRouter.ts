import express, { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { currentBusinessActor, requireAuth, type AuthContext } from './auth';
import { isCopilotRequestKey } from './aiBudget';
import { effectiveAiServiceConfig } from './aiServicePreferences';
import { prepareLocalAiAttemptRuntime, withAiAttemptSettlement } from './aiWorkspace/attemptGateway';
import { decodeIsolated, documentExcerpt, isolatedDecoderAvailable, validateDocument } from './aiFieldDocument';
import { BusinessWriteError } from './postgres/businessCommands';
import { recordAuditEntry } from './businessAudit';
import type { NewsroomDatabase } from './db';
import type { AppConfig } from './config';
import type { CopilotWorkspace } from '../shared/aiReview';

const workspaceSchema = z.enum(['newsroom', 'programmes']);

export function aiFieldDocumentRouter(db: NewsroomDatabase, config: AppConfig, limiter: RequestHandler,
  allowed: (actor: AuthContext, workspace: CopilotWorkspace) => boolean,
  role: (actor: AuthContext) => string) {
  const router = Router();
  const { maxBytes, isolatedOcr } = config.aiAttachments;
  let extracting = false;
  router.use(requireAuth, (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    const workspace = workspaceSchema.safeParse(req.query.workspace);
    if (!workspace.success || !allowed(req.auth!, workspace.data)) throw new BusinessWriteError(403, 'لا تتوفر صلاحية قراءة المرفقات في هذا المجال.');
    if (!maxBytes || !effectiveAiServiceConfig(db, config).generationEnabled) {
      throw new BusinessWriteError(403, 'أوقفت الإدارة معالجة المرفقات.');
    }
    next();
  });
  router.get('/', (_req, res) => {
    res.json({ data: { maxBytes, binary: isolatedDecoderAvailable(isolatedOcr) } });
  });
  router.post('/', limiter, express.raw({ type: 'application/octet-stream', limit: maxBytes, inflate: false }), async (req, res) => {
    const query = z.strictObject({ workspace: workspaceSchema, extension: z.string().min(2).max(5) }).safeParse(req.query);
    const requestKey = req.get('Idempotency-Key');
    if (!query.success || !requestKey || !isCopilotRequestKey(requestKey) || !req.is('application/octet-stream')) {
      throw new BusinessWriteError(400, 'راجع نوع الملف ومعرّف الطلب.');
    }
    const { workspace, extension } = query.data;
    const text = validateDocument(req.body, extension, maxBytes);
    if (text === undefined) {
      if (!isolatedDecoderAvailable(isolatedOcr)) throw new BusinessWriteError(503, 'لم تُفعّل قراءة الصور وPDF المعزولة على الخادم.');
      if (extracting) throw new BusinessWriteError(429, 'هناك ملف قيد المعالجة الآن. أعد المحاولة بعد قليل.');
    }
    const original = req.auth!;
    const current = () => {
      const actor = currentBusinessActor(db, { userId: original.user.id, sessionId: original.sessionId }, true);
      if (!actor || actor.user.stationId !== original.user.stationId || actor.user.departmentId !== original.user.departmentId ||
        role(actor) !== role(original) || !allowed(actor, workspace)) throw new BusinessWriteError(403, 'تغيّرت صلاحياتك أثناء المعالجة.');
      const service = effectiveAiServiceConfig(db, config, true);
      if (!service.generationEnabled) throw new BusinessWriteError(403, 'أوقفت الإدارة معالجة المرفقات.');
      return { actor, service };
    };
    const { attempt, revision } = db.transaction(() => {
      const { actor, service } = current();
      const scope = { stationId: actor.user.stationId ?? null, departmentId: actor.user.departmentId ?? null, feature: 'ATTACHMENT' };
      // Shared on-host accounting bucket, as for local-whisper. No provider transport is created.
      const attempt = prepareLocalAiAttemptRuntime(db, service.config, {
        ...scope, actorId: actor.user.id, provider: 'ollama', modelId: 'local-document-extraction',
      });
      const count = attempt.take(role(actor), { scope, requestKey });
      if (!count.allowed) {
        if (count.denial === 'request-repeated' || count.denial === 'request-expired') {
          throw new BusinessWriteError(409, 'انتهت صلاحية الطلب أو سبق احتسابه. راجع الرصيد قبل إعادة المحاولة.');
        }
        if (count.budget.blocked) throw new BusinessWriteError(503, 'تعذّر التحقق من رصيد المساعد.');
        throw new BusinessWriteError(429, 'نقاطك أو حصتك المتبقية لا تكفي لمعالجة المرفق.');
      }
      return { attempt, revision: service.revision };
    });
    if (text === undefined) extracting = true;
    try {
      const data = await withAiAttemptSettlement(attempt.accounting, async () => {
        const excerpt = documentExcerpt(text ?? await decodeIsolated(req.body, extension, isolatedOcr));
        db.transaction(() => {
          const { actor, service } = current();
          if (service.revision !== revision) throw new BusinessWriteError(409, 'تغيّرت إعدادات المساعد أثناء المعالجة.');
          recordAuditEntry(db, actor.user, 'AI_ATTACHMENT_READ', 'ai', requestKey, 'INFO',
            'قراءة مرفق محلي · ' + workspace + ' · ' + extension + ' · ' + req.body.length, req.ip);
        });
        return excerpt;
      });
      res.json({ data });
    } finally {
      if (text === undefined) extracting = false;
    }
  });
  return router;
}
