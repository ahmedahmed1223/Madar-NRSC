import express, { type Request } from 'express';
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { INTAKE_CHUNK_BYTES } from '../shared/intakeChunk';
import { cleanIntakeParts, intakeSource, removeIntakeParts, saveIntakePart, startIntakeParts } from './intakeResume';
import { guestKey } from '../shared/episodePlan';
import { newId } from '../shared/ids';
import { MODULE_UNAVAILABLE } from '../shared/moduleAccess';
import type { AuditLog, Episode, Guest } from '../types';
import { buildAuthContext, requireAuth } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase, UploadRecord, WorkUploadRecord } from './db';
import { sendEmail } from './delivery';
import { guestTechnicalEmail } from './guestTechInvitations';
import { moduleAllowed } from './moduleAccess';
import { createRateLimiter } from './rateLimit';
import { changeBus } from './sync';
import { mediaUploadPersistence, queueCopiesForUpload } from './storage';
import { ALLOWED_UPLOAD_TYPES, MEDIA_FILE_URL_PREFIX, receiveUpload, removeUpload, sendErrorAfterDrain, UploadError } from './uploads';
import { canRead, POLICIES } from './policy';
import { canUploadWorkDeliverable, receiveWorkUpload, removeUnreferencedWorkUpload, stampWorkDeliverables, WORK_FILE_URL_PREFIX, WORK_UPLOAD_TYPES } from './workDeliverables';
import type { IntakeTicket } from './externalIntakeTickets';
import { activeIntakeIssuer as activeUser, intakeGuestTarget, issueContributorDropLink, issueIntakeTicket as issue, readIntakeTicket as readTicket } from './externalIntakeTickets';

const uploadTypes = Object.fromEntries(Object.entries(ALLOWED_UPLOAD_TYPES).filter(([mime]) => /^(audio|video)\//.test(mime)));
const invalid = 'الرابط غير صالح أو انتهت صلاحيته.';
const invalidResponse = { success: false, error: invalid };

function mayIssueGuestCheck(req: Request) {
  const auth = req.auth!;
  return auth.can('episodes.edit') || auth.can('programs.manage');
}

function mayRedeemDropLink(db: NewsroomDatabase, issuer: string) {
  const user = activeUser(db, issuer);
  if (!user) return false;
  const auth = buildAuthContext(db, user, 'external-intake');
  return moduleAllowed(auth, 'media') && auth.can('media.upload');
}

/** The bearer grants upload only: recheck the issuing user's current canonical work permissions. */
function workIntakeTarget(db: NewsroomDatabase, ticket: IntakeTicket, requireVersion = true) {
  const collection = ticket.targetCollection;
  if (collection !== 'tasks' && collection !== 'productionCards') return null;
  const user = activeUser(db, ticket.issuer);
  const row = ticket.targetId ? db.getRow(collection, ticket.targetId) : null;
  if (!user || !row || row.d.deletedAt || requireVersion && row.v !== ticket.targetVersion) return null;
  const auth = buildAuthContext(db, user, 'external-intake');
  const lookup = (c: any, id: string) => db.getRow(c, id)?.d;
  if (!moduleAllowed(auth, collection === 'tasks' ? 'tasks' : 'assignments') || !canUploadWorkDeliverable(auth) || !canRead(auth, collection, row.d, lookup)) return null;
  const candidate = { ...row.d, deliverables: [...(row.d.deliverables || []), { id: 'intake-probe', kind: 'link', name: 'External file', url: 'https://example.invalid/intake' }] };
  const list = (c: any) => db.listCollection(c).map(item => item.d);
  if (POLICIES[collection]({ auth, collection, kind: 'update', before: row.d, after: candidate, list })) return null;
  return { row, collection, auth, list };
}

function auditIntake(db: NewsroomDatabase, issuerId: string, actionType: string, targetId: string, details: string) {
  const issuer = activeUser(db, issuerId);
  if (!issuer) return;
  const entry: AuditLog = {
    id: newId('aud'), userId: issuerId, userName: issuer.fullName, userRole: issuer.role,
    actionType, targetEntity: 'EXTERNAL_INTAKE', targetId, severity: 'INFO', details, timestamp: new Date().toISOString(),
  };
  db.writeRow('auditLogs', entry.id, entry, db.positionBounds('auditLogs').min - 1, issuerId);
}

export function externalIntakeRouter(db: NewsroomDatabase, config: AppConfig) {
  const router = express.Router();
  const uploading = new Set<string>();
  const maxUpload = Math.min(config.mediaMaxUploadBytes, 256 * 1024 * 1024);
  const denied = (res: express.Response) => res.status(410).json(invalidResponse);
  router.use((_req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  const externalLimit = createRateLimiter({ windowMs: 60_000, max: 30, key: req => req.ip || 'unknown',
    message: 'طلبات استقبال كثيرة من هذه الشبكة. انتظر دقيقة ثم حاول مجددًا.' });
  router.use(['/info', '/upload', '/upload-progress', '/speed', '/guest-result'], externalLimit);

  router.post('/links', requireAuth, createRateLimiter({ windowMs: 60_000, max: 10, key: req => req.auth!.user.id,
    message: 'انتظر دقيقة قبل إنشاء روابط أخرى.' }), async (req, res) => {
    const kind = req.body.kind;
    const auth = req.auth!;
    if (kind === 'work') {
      const target = workIntakeTarget(db, { kind, issuer: auth.user.id, expiresAt: '', targetCollection: req.body.targetCollection, targetId: req.body.targetId }, false);
      if (!target) return res.status(403).json({ success: false, error: 'صلاحياتك لا تسمح باستقبال ملفات لهذا العمل أو بلغ حد المرفقات.' });
      const issued = issueContributorDropLink(db, auth.user.id, { targetCollection: target.collection, targetId: target.row.id, targetVersion: target.row.v });
      if (issued.status === 'paused') return res.status(403).json({ success: false, error: 'إنشاء روابط الرفع الخارجي متوقف في الإعدادات.' });
      if (issued.status === 'limited') { res.setHeader('Retry-After', String(issued.retryAfter)); return res.status(429).json({ success: false, error: 'بلغت الحد اليومي لروابط الرفع الخارجي.' }); }
      auditIntake(db, auth.user.id, 'INTAKE_LINK_ISSUED', target.row.id, 'إنشاء رابط استلام ملف لمهمة أو تكليف');
      changeBus.emit('rev', db.currentRev());
      return res.json({ success: true, data: { path: issued.path, expiresAt: issued.expiresAt } });
    }
    if (kind === 'upload') {
      if (!moduleAllowed(auth, 'media')) return res.status(403).json({ success: false, error: MODULE_UNAVAILABLE });
      if (!auth.can('media.upload')) return res.status(403).json({ success: false, error: 'صلاحية رفع الوسائط مطلوبة.' });
      const issued = issueContributorDropLink(db, auth.user.id);
      if (issued.status === 'paused') {
        return res.status(403).json({ success: false, error: 'إنشاء روابط الرفع الخارجي متوقف في الإعدادات.' });
      }
      if (issued.status === 'limited') {
        res.setHeader('Retry-After', String(issued.retryAfter));
        return res.status(429).json({ success: false, code: 'RATE_LIMITED', error: 'بلغت الحد اليومي لروابط الرفع الخارجي.' });
      }
      auditIntake(db, auth.user.id, 'INTAKE_LINK_ISSUED', 'media', 'إنشاء رابط رفع خارجي إلى الوسائط');
      changeBus.emit('rev', db.currentRev());
      return res.json({ success: true, data: { path: issued.path, expiresAt: issued.expiresAt } });
    }
    const { episodeId, bulletinStoryId, guestId, email } = req.body;
    const subject = {
      episodeId: typeof episodeId === 'string' ? episodeId : undefined,
      bulletinStoryId: typeof bulletinStoryId === 'string' ? bulletinStoryId : undefined,
      guestId: typeof guestId === 'string' ? guestId : undefined,
    };
    const target = kind === 'guest' && subject.guestId ? intakeGuestTarget(db, { ...subject, issuer: auth.user.id }) : null;
    const canInvite = target?.kind === 'episode' ? mayIssueGuestCheck(req)
      : target?.kind === 'bulletin' && (auth.can('bulletins.manage') || auth.can('bulletins.edit') && [target.bulletin.editorId, target.story.writerId].includes(auth.user.id));
    if (!target || !canInvite) return res.status(404).json({ success: false, error: 'اختر ضيفًا مؤكدًا يشارك عبر الإنترنت.' });
    const address = (db.getRow('guests', guestId)?.d as Guest | undefined)?.email?.trim();
    if (email === true && (!config.mail || !config.appUrl || !address)) return res.status(400).json({ success: false, error: 'أضف بريد الضيف واضبط البريد وعنوان مدار لإرسال الرابط.' });
    const expiresAt = new Date(Date.now() + 12 * 3600_000).toISOString();
    const path = issue(db, { kind, issuer: auth.user.id, ...subject, expiresAt });
    auditIntake(db, auth.user.id, 'GUEST_CHECK_LINK_ISSUED', target.row.id, 'إنشاء رابط فحص تقني للضيف');
    changeBus.emit('rev', db.currentRev());
    if (email === true) {
      try { await sendEmail(config, address!, guestTechnicalEmail(config.appUrl!, path)); }
      catch { return res.status(502).json({ success: false, error: 'تعذر الإرسال بالبريد. أنشئ رابطًا لنسخه.', data: { path, expiresAt } }); }
    }
    return res.json({ success: true, data: { path, expiresAt, emailed: email === true } });
  });

  router.post('/info', (req, res) => {
    const found = readTicket(db, req.body.token);
    if (!found) return denied(res);
    const { ticket } = found;
    const valid = ticket.kind === 'work' ? workIntakeTarget(db, ticket) : ticket.kind === 'upload' ? mayRedeemDropLink(db, ticket.issuer)
      : activeUser(db, ticket.issuer) && intakeGuestTarget(db, ticket);
    if (!valid) return denied(res);
    return res.json({ success: true, data: { kind: ticket.kind, expiresAt: ticket.expiresAt, maxUpload } });
  });

  const validUpload = (ticket: IntakeTicket) => ticket.kind === 'work' ? !!workIntakeTarget(db, ticket)
    : ticket.kind === 'upload' && mayRedeemDropLink(db, ticket.issuer);
  const manifest = z.object({
    name: z.string().min(1).max(255), mime: z.string().min(1).max(128), size: z.number().int().positive().max(maxUpload),
    hashes: z.array(z.string().regex(/^[a-f0-9]{64}$/)).min(1).max(Math.ceil(maxUpload / INTAKE_CHUNK_BYTES)),
  }).refine(input => input.hashes.length === Math.ceil(input.size / INTAKE_CHUNK_BYTES));
  const fingerprint = ({ name, mime, size, hashes }: z.infer<typeof manifest>) =>
    createHash('sha256').update(JSON.stringify([name, mime, size, hashes])).digest('hex');
  router.post('/upload-progress', async (req, res) => {
    const found = readTicket(db, req.body?.token, false, true);
    if (!found) return denied(res);
    const parsed = manifest.safeParse(req.body);
    if (found.ticket.receipt) {
      if (!parsed.success || fingerprint(parsed.data) !== found.ticket.receiptManifest) return denied(res);
      return res.json({ receipt: found.ticket.receipt });
    }
    if (!validUpload(found.ticket)) return denied(res);
    if (!parsed.success || !Object.hasOwn(found.ticket.kind === 'work' ? WORK_UPLOAD_TYPES : uploadTypes, parsed.data.mime)) {
      return res.status(400).json({ error: 'نوع الملف أو حجمه غير مدعوم.' });
    }
    await cleanIntakeParts(config.dataDir);
    const partial = startIntakeParts(db, req.body.token, parsed.data);
    if (!partial) return res.status(409).json({ error: 'يلزم اختيار الملف نفسه لاستئناف الرفع.' });
    return res.json({ next: partial.next });
  });
  router.post('/upload-chunk', createRateLimiter({ windowMs: 60_000, max: 100, key: req => req.ip || 'unknown',
    message: 'انتظر قليلًا ثم استأنف الرفع.' }), (req, res, next) => {
    const found = readTicket(db, req.get('X-Madar-Intake'));
    if (!found?.ticket.partial || !validUpload(found.ticket)) return sendErrorAfterDrain(req, res, 410, invalidResponse);
    next();
  }, express.raw({ type: 'application/octet-stream', limit: INTAKE_CHUNK_BYTES, inflate: false }), async (req, res) => {
    const token = req.get('X-Madar-Intake')!;
    const found = readTicket(db, token);
    if (!found?.ticket.partial || !validUpload(found.ticket)) return denied(res);
    const index = found.ticket.partial.next;
    if (uploading.has(found.key) || !Buffer.isBuffer(req.body) || req.get('X-Chunk-Index') !== String(index)) {
      return res.status(409).json({ error: 'تحقق من آخر جزء مؤكد.' });
    }
    uploading.add(found.key);
    try {
      if (!await saveIntakePart(db, config.dataDir, token, found.ticket, req.body)) {
        return res.status(409).json({ error: 'تعذّر مطابقة جزء الملف. استأنف الرفع.' });
      }
      return res.json({ next: index + 1 });
    } finally { uploading.delete(found.key); }
  });
  router.post('/upload', async (req, res) => {
    const token = req.get('X-Madar-Intake');
    const resume = req.get('X-Intake-Complete') === '1';
    const found = readTicket(db, token, false, resume);
    if (resume && found?.ticket.receipt) return res.json({ success: true, receipt: found.ticket.receipt });
    if (resume && (!found?.ticket.partial || !validUpload(found.ticket))) return denied(res);
    const receipt = resume ? newId('receipt') : undefined;
    const receiptManifest = resume && found?.ticket.partial ? fingerprint(found.ticket.partial) : undefined;
    const source = async (ticket: IntakeTicket) => {
      if (!resume) return req;
      const stream = await intakeSource(config.dataDir, ticket);
      if (!stream) throw new UploadError(409, 'لم يكتمل رفع أجزاء الملف.');
      return stream;
    };
    if (found?.ticket.kind === 'work') {
      if (uploading.has(found.key) || !workIntakeTarget(db, found.ticket)) return sendErrorAfterDrain(req, res, 410, invalidResponse);
      uploading.add(found.key);
      let workUpload: WorkUploadRecord | undefined;
      try {
        workUpload = await receiveWorkUpload(await source(found.ticket), db, config.dataDir, maxUpload, found.ticket.issuer);
        const saved = workUpload;
        const committed = db.transaction(() => {
          if (!readTicket(db, token, true)) return false;
          const target = workIntakeTarget(db, found.ticket);
          if (!target) return false;
          const deliverable = { id: saved.id, kind: 'file', name: saved.originalName, uploadId: saved.id, url: WORK_FILE_URL_PREFIX + saved.id };
          const after = stampWorkDeliverables(db, target.row.d, { ...target.row.d, deliverables: [...(target.row.d.deliverables || []), deliverable] }, target.auth);
          if (POLICIES[target.collection]({ auth: target.auth, collection: target.collection, kind: 'update', before: target.row.d, after, list: target.list })) return false;
          const now = new Date().toISOString();
          db.writeRow(target.collection, target.row.id, { ...after, updatedAt: now }, target.row.p, found.ticket.issuer);
          db.setMeta(found.key, JSON.stringify({ ...found.ticket, usedAt: now, receipt, receiptManifest, partial: undefined }));
          auditIntake(db, found.ticket.issuer, 'INTAKE_UPLOAD_RECEIVED', target.row.id, 'استلام ملف خارجي لمهمة أو تكليف');
          return true;
        });
        if (!committed) return denied(res);
        changeBus.emit('rev', db.currentRev());
        removeIntakeParts(config.dataDir, found.ticket);
        return res.status(201).json({ success: true, receipt });
      } catch (error) {
        return sendErrorAfterDrain(req, res, error instanceof UploadError ? error.status : 500, { success: false, error: error instanceof UploadError ? error.message : 'تعذر استلام الملف.' });
      } finally {
        if (workUpload) removeUnreferencedWorkUpload(db, config.dataDir, workUpload.id);
        uploading.delete(found.key);
      }
    }
    if (!found || found.ticket.kind !== 'upload' || uploading.has(found.key) || !mayRedeemDropLink(db, found.ticket.issuer)) {
      return sendErrorAfterDrain(req, res, 410, invalidResponse);
    }
    const mayCommit = (lock = false) => readTicket(db, token, lock) && mayRedeemDropLink(db, found.ticket.issuer);
    uploading.add(found.key);
    let upload: UploadRecord | undefined;
    try {
      const destination = mediaUploadPersistence(db, config);
      upload = await receiveUpload(await source(found.ticket), db, config.dataDir, maxUpload, found.ticket.issuer, {
        allowed: uploadTypes,
        persistence: destination && {
          ...destination,
          commit(record, sourcePath) {
            if (!mayCommit()) throw new UploadError(410, invalid);
            return destination.commit(record, sourcePath);
          },
        },
      });
      const savedUpload = upload;
      const id = newId('media');
      const recorded = db.transaction(() => {
        if (!mayCommit(true)) return false;
        const now = new Date().toISOString();
        const mediaType = savedUpload.mimeType.startsWith('audio/') ? 'AUDIO' : 'VIDEO';
        db.writeRow('media', id, {
          id, title: savedUpload.originalName, fileName: savedUpload.originalName, mediaType, mimeType: savedUpload.mimeType,
          fileSize: savedUpload.sizeBytes, url: `${MEDIA_FILE_URL_PREFIX}${savedUpload.id}`, tags: ['رفع خارجي'],
          ownerId: found.ticket.issuer, uploadedById: found.ticket.issuer, uploadedAt: now, createdAt: now,
          rights: { status: 'UNKNOWN' },
          ...(mediaType === 'VIDEO' && { videoStatus: 'RAW' }),
        }, db.positionBounds('media').min - 1, found.ticket.issuer);
        queueCopiesForUpload(db, savedUpload);
        db.setMeta(found.key, JSON.stringify({ ...found.ticket, usedAt: now, receipt, receiptManifest, partial: undefined }));
        auditIntake(db, found.ticket.issuer, 'INTAKE_UPLOAD_RECEIVED', id, 'استلام ملف خارجي في الوسائط');
        return true;
      });
      if (!recorded) {
        removeUpload(db, config.dataDir, upload.id);
        upload = undefined;
        return denied(res);
      }
      upload = undefined;
      changeBus.emit('rev', db.currentRev());
      removeIntakeParts(config.dataDir, found.ticket);
      return res.status(201).json({ success: true, receipt });
    } catch (error) {
      if (upload) removeUpload(db, config.dataDir, upload.id);
      return sendErrorAfterDrain(req, res, error instanceof UploadError ? error.status : 500, {
        success: false, error: error instanceof UploadError ? error.message : 'تعذر استلام الملف.',
      });
    } finally { uploading.delete(found.key); }
  });

  router.post('/speed', express.raw({ type: 'application/octet-stream', limit: '256kb' }), (req, res) => {
    const found = readTicket(db, req.get('X-Madar-Intake'));
    if (!found || found.ticket.kind !== 'guest' || !intakeGuestTarget(db, found.ticket)) return denied(res);
    return Buffer.isBuffer(req.body) ? res.json({ success: true, bytes: req.body.length }) : res.status(400).json({ success: false });
  });

  router.post('/guest-result', (req, res) => {
    const found = readTicket(db, req.body.token);
    if (!found || found.ticket.kind !== 'guest' || !activeUser(db, found.ticket.issuer)) return denied(res);
    const target = intakeGuestTarget(db, found.ticket);
    if (!target) return denied(res);
    const { camera, microphone, light, uploadMbps } = req.body;
    if ([camera, microphone, light].some(value => typeof value !== 'boolean') ||
      typeof uploadMbps !== 'number' || !Number.isFinite(uploadMbps) || uploadMbps < 0 || uploadMbps > 10_000) {
      return res.status(400).json({ success: false, error: 'نتيجة الفحص غير صالحة.' });
    }
    const now = new Date().toISOString();
    const ready = camera && microphone && light && uploadMbps >= 2;
    const status = ready ? 'PASSED' : 'FAILED';
    const note = `فحص ذاتي. الكاميرا ${camera ? 'تعمل' : 'تحتاج فحصًا'}، الميكروفون ${microphone ? 'يعمل' : 'يحتاج فحصًا'}، الإضاءة ${light ? 'كافية' : 'ضعيفة'}، الرفع ${uploadMbps.toFixed(1)} Mbps.`;
    const saved = db.transaction(() => {
      const currentTicket = readTicket(db, req.body.token, true);
      if (!currentTicket || currentTicket.ticket.kind !== 'guest' || !activeUser(db, currentTicket.ticket.issuer)) return false;
      const currentTarget = intakeGuestTarget(db, currentTicket.ticket);
      if (!currentTarget) return false;
      if (currentTarget.kind === 'episode') {
        const guests = (currentTarget.episode.guests || []).map(guest => guestKey(guest) === currentTicket.ticket.guestId ? {
          ...guest, technicalCheckStatus: status, technicalCheckAt: now, technicalCheckNote: note,
        } : guest);
        db.writeRow('episodes', currentTarget.row.id, { ...currentTarget.episode, guests, updatedAt: now }, currentTarget.row.p, null);
      } else {
        const remoteGuest = { ...currentTarget.story.remoteGuest, check: { status, at: now, note } };
        db.writeRow('bulletinStories', currentTarget.row.id, { ...currentTarget.story, remoteGuest, updatedAt: now }, currentTarget.row.p, null);
      }
      db.setMeta(currentTicket.key, JSON.stringify({ ...currentTicket.ticket, usedAt: now }));
      auditIntake(db, currentTicket.ticket.issuer, 'GUEST_CHECK_RECEIVED', currentTarget.row.id, 'استلام نتيجة الفحص التقني للضيف');
      return true;
    });
    if (!saved) return denied(res);
    changeBus.emit('rev', db.currentRev());
    return res.json({ success: true, ready });
  });
  return router;
}
