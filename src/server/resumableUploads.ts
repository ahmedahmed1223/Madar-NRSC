import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import express, { type ErrorRequestHandler, type Request } from 'express';
import { newId } from '../shared/ids';
import { ALLOWED_UPLOAD_TYPES, MEDIA_FILE_URL_PREFIX, sendErrorAfterDrain, type StagedUploadPersistence, UploadError, uploadsDir, validateUploadSignature } from './uploads';
import type { NewsroomDatabase, UploadRecord } from './db';
import { logger } from './logger';
import type { MediaStoragePlace } from '../shared/storage';
import { managedMediaPlace, managedMediaReference, registerManagedDestination } from './managedMediaDestination';

const CHUNK_BYTES = 2 * 1024 * 1024;
const STAGE_TTL = 2 * 60 * 60 * 1000;
const SESSION_ID = /^upl-[A-Za-z0-9_-]+$/;
const FIELD_UPLOAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

class UploadProgressChanged extends UploadError {
  constructor(message: string) { super(409, message); }
}

export function checkFieldUploadOwner(req: Request, dbId: string): void {
  const owner = req.get('X-Madar-Upload-Owner');
  const database = req.get('X-Madar-Upload-Database');
  const station = req.get('X-Madar-Upload-Station');
  if (station !== undefined && station !== encodeURIComponent(req.auth!.user.stationId ?? '')) {
    throw new UploadError(403, 'تغيّرت محطة الحساب. ارجع إلى محطة الرفع الأصلية للمتابعة.');
  }
  if (owner !== undefined && owner !== encodeURIComponent(req.auth!.user.id)) {
    throw new UploadError(403, 'سجّل الدخول بحساب صاحب الملفات قبل استئناف الرفع');
  }
  if (database !== undefined && database !== encodeURIComponent(dbId)) {
    throw new UploadError(409, 'تغيّرت قاعدة البيانات؛ احتفظ بملفاتك وراجع مدير النظام');
  }
}

export interface ResumableDestination { id: string; folder: string; binding: string; requestedFolder?: string; stationId?: string; uploadBase?: string }

interface Stage {
  id: string;
  ownerStationId?: string | null;
  owner: string;
  originalName: string;
  mimeType: string;
  size: number;
  offset: number;
  chunkHashes?: (string | null)[];
  touchedAt: number;
  destination?: ResumableDestination;
  registerInLibrary?: boolean;
  catalog?: boolean;
  completed?: ReturnType<typeof uploaded>;
}

async function validateStagedChunks(file: string, stage: Stage): Promise<void> {
  if (!stage.chunkHashes?.length) return;
  const handle = await fs.promises.open(file, 'r');
  try {
    const buffer = Buffer.alloc(CHUNK_BYTES);
    for (const [index, expected] of stage.chunkHashes.entries()) {
      if (expected === null) continue;
      const start = index * CHUNK_BYTES;
      const size = Math.min(CHUNK_BYTES, stage.size - start);
      let received = 0;
      while (received < size) {
        const { bytesRead } = await handle.read(buffer, received, size - received, start + received);
        if (!bytesRead) throw new UploadProgressChanged('ملف الرفع المؤقت غير مكتمل. أعد الرفع.');
        received += bytesRead;
      }
      if (createHash('sha256').update(buffer.subarray(0, size)).digest('hex') !== expected) {
        throw new UploadProgressChanged('تغيّر محتوى الملف المؤقت. أعد الرفع من البداية.');
      }
    }
  } finally { await handle.close(); }
}

function safeUploadName(value: unknown) {
  return path.basename(typeof value === 'string' ? value : '').replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';
}

function uploaded(record: UploadRecord, storageLocation?: MediaStoragePlace) {
  return { id: record.id, url: `${MEDIA_FILE_URL_PREFIX}${record.id}`, mimeType: record.mimeType, sizeBytes: record.sizeBytes, originalName: record.originalName,
    ...(storageLocation && { storageLocation }) };
}

export function createResumableUploadRouter(
  db: NewsroomDatabase,
  dataDir: string,
  maxBytes: number,
  onCompleted?: (record: UploadRecord, request: Request) => void,
  persistence?: () => StagedUploadPersistence | undefined,
  remote?: {
    choose: (req: Request) => ResumableDestination | undefined;
    authorize: (destination: ResumableDestination, req: Request) => void;
    complete: (destination: ResumableDestination, req: Request, record: UploadRecord, localFile: string, registerInLibrary: boolean) =>
      Promise<{ url: string; name: string; location: MediaStoragePlace; stationId?: string }>;
  },
): express.Router {
  const router = express.Router();
  const directory = path.join(dataDir, 'resumable-media');
  const stagePath = (id: string) => path.join(directory, `${id}.json`);
  const bytesPath = (id: string) => path.join(directory, `${id}.part`);
  const inFlight = new Map<string, Request>();
  router.use((req, res, next) => {
    res.set('Cache-Control', 'no-store');
    checkFieldUploadOwner(req, db.dbId);
    next();
  });

  function removeStage(id: string) {
    fs.rmSync(stagePath(id), { force: true });
    fs.rmSync(`${stagePath(id)}.tmp`, { force: true });
    fs.rmSync(bytesPath(id), { force: true });
  }

  function loadStage(id: string): Stage | null {
    if (!SESSION_ID.test(id) || !fs.existsSync(stagePath(id))) return null;
    const stage = JSON.parse(fs.readFileSync(stagePath(id), 'utf8')) as Stage;
    if (Date.now() - stage.touchedAt > STAGE_TTL && !inFlight.has(id)) {
      removeStage(id);
      return null;
    }
    return stage;
  }

  function writeStage(stage: Stage) {
    const file = stagePath(stage.id);
    fs.writeFileSync(`${file}.tmp`, JSON.stringify(stage), { flush: true });
    fs.renameSync(`${file}.tmp`, file);
  }

  const routeId = (req: Request) => typeof req.params.id === 'string' ? req.params.id : '';
  const requestOwner = (req: Request) => req.auth!.user.id;
  function authorizeDestination(req: Request, choice?: ResumableDestination) {
    if (!choice) return;
    if (!remote) throw new UploadError(409, 'لم تعد وجهة الرفع متاحة');
    remote.authorize(choice, req);
  }

  const stationKey = (id: string) => 'media.field.station.' + id;
  const stationOf = (req: Request) => req.auth!.user.stationId ?? null;
  function checkStation(req: Request, stage: Stage) {
    // Older interrupted uploads did not store a station. Preserve their existing destination checks.
    if (stage.ownerStationId !== undefined && stage.ownerStationId !== stationOf(req)) {
      throw new UploadError(404, 'جلسة الرفع غير متاحة');
    }
  }
  function checkReceipt(req: Request, id: string) {
    const station = db.getMeta(stationKey(id));
    if (station !== null && station !== JSON.stringify(stationOf(req))) throw new UploadError(404, 'جلسة الرفع غير متاحة');
  }

  function ownedStage(req: Request, verifyDestination = true) {
    const stage = loadStage(routeId(req));
    if (!stage || stage.owner !== requestOwner(req)) throw new UploadError(404, 'جلسة الرفع غير متاحة');
    // Keep the existing 409 for an automatic folder whose station changed.
    // A still-authorized destination must also pass the origin station check.
    if (verifyDestination) authorizeDestination(req, stage.destination);
    checkStation(req, stage);
    return stage;
  }

  function ownedCompletedUpload(req: Request): UploadRecord | undefined {
    const id = routeId(req);
    const current = SESSION_ID.test(id) ? db.getUpload(id) : undefined;
    if (current?.scope !== 'media' || current.uploadedBy !== requestOwner(req)) return undefined;
    checkReceipt(req, id);
    authorizeDestination(req, managedMediaReference(db, current));
    return current;
  }

  function fieldStageId(req: Request, key: unknown) {
    if (typeof key !== 'string' || !FIELD_UPLOAD_ID.test(key) ||
      !req.get('X-Madar-Upload-Owner') || !req.get('X-Madar-Upload-Database')) {
      throw new UploadError(400, 'معرّف الرفع الميداني غير صالح');
    }
    return 'upl-' + createHash('sha256').update(JSON.stringify([db.dbId, requestOwner(req), key.toLowerCase()]))
      .digest('base64url').slice(0, 32);
  }

  router.post('/', (req, res) => {
    const { name, mimeType, size, clientUploadId, registerInLibrary } = req.body ?? {};
    if (typeof mimeType !== 'string' || !Object.prototype.hasOwnProperty.call(ALLOWED_UPLOAD_TYPES, mimeType)) throw new UploadError(415, 'نوع الملف غير مدعوم');
    if (!Number.isSafeInteger(size) || size <= 0) throw new UploadError(400, 'حجم الملف غير صالح');
    if (size > maxBytes) throw new UploadError(413, 'حجم الملف أكبر من الحد المسموح');
    const fieldId = clientUploadId === undefined ? undefined : fieldStageId(req, clientUploadId);
    const originalName = safeUploadName(name);
    const destination = remote?.choose(req);
    const sameDestination = (previous?: ResumableDestination) =>
      previous?.id === destination?.id && previous?.binding === destination?.binding &&
      (previous?.requestedFolder ?? previous?.folder) === (destination?.requestedFolder ?? destination?.folder) &&
      (previous?.stationId === undefined || previous.stationId === destination?.stationId);
    if (fieldId) {
      const ready = db.getUpload(fieldId);
      if (ready?.scope === 'media' && ready.uploadedBy === requestOwner(req)) {
        checkReceipt(req, fieldId);
        if (ready.sizeBytes !== size || ready.mimeType !== mimeType || ready.originalName !== originalName) {
          throw new UploadError(409, 'اختر الملف الأصلي المرتبط بهذه العملية');
        }
        if (!sameDestination(managedMediaReference(db, ready))) throw new UploadError(409, 'تغيّرت وجهة هذا الرفع الميداني');
        res.json({ data: { id: fieldId, offset: size, chunkBytes: CHUNK_BYTES, completed: uploaded(ready, managedMediaPlace(db, req, ready)) } });
        return;
      }
      const previous = loadStage(fieldId);
      if (previous) {
        if (previous.owner !== requestOwner(req) || previous.size !== size || previous.mimeType !== mimeType || previous.originalName !== originalName) {
          throw new UploadError(409, 'اختر الملف الأصلي المرتبط بهذه العملية');
        }
        if (!sameDestination(previous.destination)) throw new UploadError(409, 'تغيّرت وجهة هذا الرفع الميداني');
        checkStation(req, previous);
        res.json({ data: { id: fieldId, offset: previous.offset, chunkBytes: CHUNK_BYTES, completed: previous.completed } });
        return;
      }
    }
    fs.mkdirSync(directory, { recursive: true });
    const stagedFiles = fs.readdirSync(directory);
    const stages = stagedFiles
      .filter(file => file.endsWith('.json'))
      .map(file => loadStage(file.slice(0, -5))).filter(stage => stage !== null);
    for (const name of stagedFiles) {
      const orphan = /^(upl-[A-Za-z0-9_-]+)\.(?:part|json\.tmp)$/.exec(name);
      if (orphan && !fs.existsSync(stagePath(orphan[1]))) {
        const file = path.join(directory, name);
        if (fs.existsSync(file) && Date.now() - fs.statSync(file).mtimeMs > STAGE_TTL) fs.rmSync(file, { force: true });
      }
    }
    const owner = requestOwner(req);
    const pending = stages.filter(stage => !stage.completed);
    if (pending.filter(stage => stage.owner === owner).length >= 2 || pending.length >= 32 || pending.reduce((total, stage) => total + stage.size, 0) + size > 4 * maxBytes) {
      throw new UploadError(429, 'مساحة الرفع المؤقت مشغولة. أكمل رفعاً سابقاً أو ألغِه ثم أعد المحاولة.');
    }
    const catalog = !!destination && !fieldId && registerInLibrary === 'catalog';
    const stage = { destination, catalog, ...(fieldId && { ownerStationId: stationOf(req) }), registerInLibrary: catalog || !!fieldId || registerInLibrary === true, id: fieldId ?? newId('upl'),
      owner, originalName, mimeType, size, offset: 0, touchedAt: Date.now() };
    try {
      fs.writeFileSync(bytesPath(stage.id), Buffer.alloc(0), { flag: 'wx' });
      writeStage(stage);
    } catch (error) {
      removeStage(stage.id);
      throw error;
    }
    res.status(201).json({ data: { id: stage.id, offset: stage.offset, chunkBytes: CHUNK_BYTES } });
  });

  router.get('/:id', (req, res) => {
    const completed = ownedCompletedUpload(req);
    if (completed) { res.json({ data: { id: completed.id, offset: completed.sizeBytes, chunkBytes: CHUNK_BYTES, completed: uploaded(completed, managedMediaPlace(db, req, completed)) } }); return; }
    const stage = ownedStage(req);
    res.json({ data: { id: stage.id, offset: stage.offset, chunkBytes: CHUNK_BYTES, completed: stage.completed } });
  });

  router.put('/:id', (req, res, next) => {
    if (ownedCompletedUpload(req)) throw new UploadProgressChanged('اكتمل الرفع. أعد قراءة آخر حالة مؤكدة.');
    const { id } = ownedStage(req);
    if (inFlight.has(id)) throw new UploadProgressChanged('توجد دفعة أخرى قيد الرفع');
    inFlight.set(id, req);
    res.once('close', () => { if (inFlight.get(id) === req) inFlight.delete(id); });
    next();
  }, express.raw({ type: 'application/octet-stream', limit: CHUNK_BYTES, inflate: false }), (req, res) => {
    const stage = ownedStage(req);
    if (req.get('X-Upload-Offset') !== String(stage.offset)) throw new UploadProgressChanged('تغير موضع الرفع. أعد المحاولة من آخر جزء مؤكد.');
    const expected = Math.min(CHUNK_BYTES, stage.size - stage.offset);
    const bytes: unknown = req.body;
    if (expected <= 0 || !Buffer.isBuffer(bytes) || bytes.length !== expected) throw new UploadError(400, 'حجم جزء الرفع غير صالح');
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (req.get('X-Upload-Sha256') !== hash) throw new UploadError(400, 'تعذر التحقق من سلامة جزء الرفع');
    const temporaryFile = bytesPath(stage.id);
    const actual = fs.statSync(temporaryFile).size;
    if (actual < stage.offset) throw new UploadError(409, 'ملف الرفع المؤقت غير مكتمل؛ أعد الرفع.');
    if (actual > stage.offset) fs.truncateSync(temporaryFile, stage.offset);
    fs.writeFileSync(temporaryFile, bytes, { flag: 'a', flush: true });
    const offset = stage.offset + bytes.length;
    // An older stage may have acknowledged chunks before their checksums were persisted.
    const chunkHashes = stage.chunkHashes ?? Array(Math.floor(stage.offset / CHUNK_BYTES)).fill(null);
    writeStage({ ...stage, offset, chunkHashes: [...chunkHashes, hash], touchedAt: Date.now() });
    inFlight.delete(stage.id);
    res.json({ data: { offset } });
  });

  router.post('/:id/complete', async (req, res) => {
    const existing = ownedCompletedUpload(req);
    if (existing) { res.json({ data: uploaded(existing, managedMediaPlace(db, req, existing)) }); return; }
    const stage = ownedStage(req);
    if (stage.completed) { res.json({ data: stage.completed }); return; }
    if (inFlight.has(stage.id) || stage.offset !== stage.size) throw new UploadProgressChanged('لم يكتمل رفع الملف بعد');
    const storedName = `${stage.id}.${ALLOWED_UPLOAD_TYPES[stage.mimeType]}`;
    const target = path.join(uploadsDir(dataDir), storedName);
    const part = bytesPath(stage.id);
    const staged = fs.existsSync(part);
    // A prior attempt may have moved the bytes before its database insert completed.
    const awaitingRegistration = staged ? part : target;
    const record: UploadRecord = { id: stage.id, storedName, originalName: stage.originalName, mimeType: stage.mimeType, sizeBytes: stage.size, uploadedBy: stage.owner, scope: 'media', createdAt: new Date().toISOString() };
    const destination = persistence?.();
    let completed: UploadRecord;
    inFlight.set(stage.id, req);
    try {
      try {
        if (!fs.existsSync(awaitingRegistration) || fs.statSync(awaitingRegistration).size !== stage.size) {
          throw new UploadProgressChanged('ملف الرفع المؤقت غير مكتمل. أعد الرفع.');
        }
        await validateStagedChunks(awaitingRegistration, stage);
        await validateUploadSignature(awaitingRegistration, stage.mimeType, stage.size);
      } catch (error) {
        if (error instanceof UploadProgressChanged || (error instanceof UploadError && error.status === 415)) {
          // A new attempt must upload fresh bytes instead of reusing this rejected stage.
          try {
            if (!staged) fs.rmSync(target, { force: true });
            removeStage(stage.id);
          } catch (cleanupError) {
            logger.warn('invalid upload staging cleanup failed', { id: record.id, error: String(cleanupError) });
          }
        }
        throw error;
      }
      if (stage.ownerStationId !== undefined) {
        const current = db.getRow('users', stage.owner)?.d;
        if (!current?.isActive || current.deletedAt || (current.stationId ?? null) !== stage.ownerStationId) {
          throw new UploadError(404, 'جلسة الرفع غير متاحة');
        }
        // Persist before the destination commits so a lost completion response remains station-bound.
        db.setMeta(stationKey(stage.id), JSON.stringify(stage.ownerStationId));
      }
      if (stage.destination) {
        if (!remote) throw new UploadError(409, 'لم تعد وجهة الرفع متاحة');
        writeStage({ ...stage, touchedAt: Date.now() });
        const registered = stage.registerInLibrary === true;
        const { url, name, location, stationId } = await remote.complete(stage.destination, req, record, awaitingRegistration, registered);
        if (registered) {
          registerManagedDestination(db, record, { ...stage.destination, name }, stage.catalog ? { ...req.auth!.user, stationId } : undefined);
          try { removeStage(stage.id); }
          catch (error) { logger.warn('upload staging cleanup failed', { id: record.id, error: String(error) }); }
          res.json({ data: uploaded(record, location) });
          return;
        }
        const completed = { ...uploaded(record, location), url };
        writeStage({ ...stage, completed, touchedAt: Date.now() });
        await fs.promises.rm(part, { force: true }).catch(() => undefined);
        res.json({ data: completed });
        return;
      } else if (destination) {
        // Keep the staged bytes on failure so the client can retry completion.
        writeStage({ ...stage, touchedAt: Date.now() });
        completed = await destination.commit(record, awaitingRegistration);
        if (!staged) {
          await fs.promises.rm(target, { force: true }).catch((error) => {
            logger.warn('upload recovery cleanup failed', { id: record.id, error: String(error) });
          });
        }
      } else {
        fs.mkdirSync(uploadsDir(dataDir), { recursive: true });
        if (staged) fs.renameSync(part, target);
        try {
          db.insertUpload(record);
          completed = record;
        } catch (error) {
          if (staged) fs.renameSync(target, part);
          throw error;
        }
      }
      try { removeStage(stage.id); }
      catch (error) { logger.warn('upload staging cleanup failed', { id: record.id, error: String(error) }); }
      try { onCompleted?.(completed, req); }
      catch (error) { logger.warn('upload post-commit operation failed', { id: record.id, error: String(error) }); }
      res.json({ data: uploaded(completed) });
    } finally {
      inFlight.delete(stage.id);
    }
  });

  router.delete('/pending/:key', (req, res) => {
    const id = fieldStageId(req, req.params.key);
    if (inFlight.has(id)) throw new UploadError(409, 'انتظر اكتمال معالجة الملف');
    const stage = loadStage(id);
    if (stage && stage.owner === requestOwner(req)) { checkStation(req, stage); removeStage(id); }
    res.sendStatus(204);
  });

  router.delete('/:id', (req, res) => {
    // Cleanup never touches the remote destination; an owner can discard local bytes.
    const stage = ownedStage(req, false);
    if (inFlight.has(stage.id)) throw new UploadError(409, 'جزء قيد الرفع');
    removeStage(stage.id);
    res.sendStatus(204);
  });

  const errors: ErrorRequestHandler = (error, req, res, _next) => {
    if (error instanceof UploadError) {
      sendErrorAfterDrain(req, res, error.status, {
        error: error.message, code: error instanceof UploadProgressChanged ? 'UPLOAD_PROGRESS_CHANGED' : error.code,
      });
      return;
    }
    if (error?.status === 413) { sendErrorAfterDrain(req, res, 413, { error: 'حجم جزء الرفع أكبر من الحد المسموح' }); return; }
    if (error?.status === 415) { sendErrorAfterDrain(req, res, 415, { error: 'نوع تحميل جزء الرفع غير مدعوم' }); return; }
    logger.warn('resumable upload failed', { error: String(error) });
    sendErrorAfterDrain(req, res, 500, { error: 'تعذر حفظ جزء الرفع' });
  };
  router.use(errors);
  return router;
}
