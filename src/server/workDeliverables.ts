import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import type { CollectionName } from '../shared/collections';
import { deliverablesError, type TaskDeliverable } from '../shared/workContext';
import type { AuthContext } from './auth';
import type { AppConfig } from './config';
import type { NewsroomDatabase, WorkUploadRecord } from './db';
import { logger } from './logger';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';
import { SyncReject } from './syncStampers';
import { receiveStagedUpload, UploadError, uploadsDir } from './uploads';

type AuthenticatedRequest = Request & { auth?: AuthContext };

export const WORK_FILE_URL_PREFIX = '/api/v1/work/files/';

/**
 * Allowed MIME types for isolated task/assignment deliverables (`work_uploads`).
 * Strictly excludes script-capable types (`image/svg+xml`, `text/html`).
 */
export const WORK_UPLOAD_TYPES: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'audio/x-wav': 'wav',
  'audio/ogg': 'ogg',
  'audio/webm': 'webm',
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'application/pdf': 'pdf',
  'text/plain': 'txt',
  'text/csv': 'csv',
  'application/msword': 'doc',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
  'application/vnd.ms-excel': 'xls',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xlsx',
  'application/vnd.ms-powerpoint': 'ppt',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'pptx',
  'application/zip': 'zip',
  'application/x-zip-compressed': 'zip',
};

export function isInlineWorkMimeType(mimeType: string): boolean {
  return (
    mimeType.startsWith('image/') ||
    mimeType.startsWith('video/') ||
    mimeType.startsWith('audio/')
  ) && mimeType !== 'image/svg+xml';
}

export function canUploadWorkDeliverable(auth: AuthContext): boolean {
  const hasWorkPerm =
    auth.can('tasks.view') ||
    auth.can('tasks.create_assign') ||
    auth.can('cards.work') ||
    auth.can('cards.manage');
  const hasWorkModule = moduleAllowed(auth, 'tasks') || moduleAllowed(auth, 'assignments');
  return hasWorkPerm && hasWorkModule;
}

export function receiveWorkUpload(
  req: Parameters<typeof receiveStagedUpload>[0],
  db: NewsroomDatabase,
  dataDir: string,
  maxBytes: number,
  userId: string,
): Promise<WorkUploadRecord> {
  return receiveStagedUpload(req, dataDir, maxBytes, userId, {
    prefix: 'wupl', allowed: WORK_UPLOAD_TYPES, insert: (record) => db.insertWorkUpload(record),
  });
}

function extractWorkUploadId(item: Partial<TaskDeliverable>): string | undefined {
  const fromField = typeof item.uploadId === 'string' && item.uploadId ? item.uploadId : undefined;
  const fromUrl = typeof item.url === 'string' && item.url.startsWith(WORK_FILE_URL_PREFIX)
    ? item.url.slice(WORK_FILE_URL_PREFIX.length).split(/[?#]/, 1)[0] || undefined
    : undefined;
  if (fromField && fromUrl && fromField !== fromUrl) {
    throw new SyncReject('INVALID', 'معرّف ملف التسليم لا يطابق مساره');
  }
  return fromField || fromUrl;
}

/** Extracts unique `work_uploads` IDs referenced by a task or productionCard's `deliverables`. */
export function workUploadIdsFromEntity(doc: any): string[] {
  if (!Array.isArray(doc?.deliverables)) return [];
  const ids = new Set<string>();
  for (const item of doc.deliverables) {
    if (!item || typeof item !== 'object') continue;
    if (typeof item.uploadId === 'string' && /^[A-Za-z0-9_-]+$/.test(item.uploadId)) {
      ids.add(item.uploadId);
    }
    if (typeof item.url === 'string' && item.url.startsWith(WORK_FILE_URL_PREFIX)) {
      const id = item.url.slice(WORK_FILE_URL_PREFIX.length).split(/[?#]/, 1)[0];
      if (/^[A-Za-z0-9_-]+$/.test(id)) ids.add(id);
    }
  }
  return [...ids];
}

function deleteWorkUploadRecordAndFile(db: NewsroomDatabase, dataDir: string, record: WorkUploadRecord): void {
  db.deleteWorkUpload(record.id);
  const baseName = record.storedName ? path.basename(record.storedName) : '';
  if (baseName && baseName === record.storedName && baseName !== '.' && baseName !== '..' && !baseName.includes('\\')) {
    const filePath = path.join(uploadsDir(dataDir), baseName);
    db.afterCommit(() => {
      try {
        fs.rmSync(filePath, { force: true });
      } catch (err) {
        logger.warn('failed to delete work upload file', { id: record.id, error: String(err) });
      }
    });
  }
}

/** Removes a `work_uploads` record and its file on disk if no active or trashed task/card still references it. */
export function removeUnreferencedWorkUpload(db: NewsroomDatabase, dataDir: string, uploadId: string): boolean {
  if (db.isWorkUploadReferenced(uploadId)) return false;
  const record = db.getWorkUpload(uploadId);
  if (!record) return false;
  deleteWorkUploadRecordAndFile(db, dataDir, record);
  return true;
}

/**
 * Purges up to `limit` orphan `work_uploads` older than `cutoffIso` that are no longer referenced
 * by any active or trashed task/card, paginating past older referenced rows in a single ref pass.
 */
export function purgeOrphanWorkUploads(
  db: NewsroomDatabase,
  dataDir: string,
  cutoffIso: string,
  limit = 1000,
  batchSize = Math.max(limit, 500),
): number {
  if (limit <= 0) return 0;
  const pageSize = Math.max(1, batchSize);
  const referenced = db.referencedWorkUploadIds();
  let removed = 0;
  let cursor: { createdAt: string; id: string } | undefined;
  while (removed < limit) {
    const batch = db.listWorkUploadsBefore(cutoffIso, pageSize, cursor);
    if (batch.length === 0) break;
    for (const record of batch) {
      if (referenced.has(record.id)) continue;
      deleteWorkUploadRecordAndFile(db, dataDir, record);
      removed += 1;
      if (removed >= limit) break;
    }
    if (batch.length < pageSize) break;
    const last = batch[batch.length - 1];
    cursor = { createdAt: last.createdAt, id: last.id };
  }
  return removed;
}

/**
 * Validates and stamps `deliverables` on `tasks` and `productionCards` during sync,
 * ensuring no user can attach another user's private `work_uploads` record.
 */
export function stampWorkDeliverables(db: NewsroomDatabase, before: any, after: any, auth: AuthContext) {
  if (after.deliverables === undefined) return after;
  const err = deliverablesError(after.deliverables);
  if (err) throw new SyncReject('INVALID', err);
  if (after.deliverables === null) {
    const { deliverables: _d, ...rest } = after;
    return rest;
  }

  const prevByUpload = new Map<string, TaskDeliverable>();
  const prevById = new Map<string, TaskDeliverable>();
  for (const prev of (before?.deliverables as TaskDeliverable[] | undefined) || []) {
    if (!prev) continue;
    if (prev.id) prevById.set(prev.id, prev);
    if (prev.kind !== 'file') continue;
    const uid = extractWorkUploadId(prev);
    if (uid) prevByUpload.set(uid, prev);
  }

  const now = new Date().toISOString();
  const stamped = (after.deliverables as TaskDeliverable[]).map((item): TaskDeliverable => {
    if (item.kind === 'link') {
      if (item.uploadId !== undefined || (typeof item.url === 'string' && item.url.includes(WORK_FILE_URL_PREFIX))) {
        throw new SyncReject('INVALID', 'الرابط الخارجي لا يمكن أن يشير إلى ملف تسليم داخلي');
      }
      const trimmedUrl = item.url.trim();
      const existingLink = prevById.get(item.id);
      const preserveAuthor = existingLink && existingLink.kind === 'link' && existingLink.url === trimmedUrl;
      return {
        id: item.id,
        kind: 'link',
        name: item.name.trim(),
        url: trimmedUrl,
        ...(item.note?.trim() ? { note: item.note.trim() } : {}),
        addedById: preserveAuthor && existingLink.addedById ? existingLink.addedById : auth.user.id,
        addedByName: preserveAuthor && existingLink.addedByName ? existingLink.addedByName : auth.user.fullName,
        addedAt: preserveAuthor && existingLink.addedAt ? existingLink.addedAt : now,
      };
    }
    const uid = extractWorkUploadId(item);
    if (!uid) {
      throw new SyncReject('INVALID', 'ملف التسليم يتطلب معرّف ملف مرفوع صالح');
    }
    const existing = prevByUpload.get(uid);
    if (existing) {
      return {
        ...existing,
        id: item.id,
        name: item.name.trim() || existing.name,
        ...(item.note?.trim() ? { note: item.note.trim() } : {}),
      };
    }
    const upload = db.getWorkUpload(uid);
    if (!upload || upload.uploadedBy !== auth.user.id) {
      throw new SyncReject('INVALID', 'ملف التسليم غير موجود أو ليس من رفعك');
    }
    return {
      id: item.id,
      kind: 'file',
      uploadId: upload.id,
      url: `${WORK_FILE_URL_PREFIX}${upload.id}`,
      name: item.name.trim() || upload.originalName,
      mimeType: upload.mimeType,
      sizeBytes: upload.sizeBytes,
      ...(item.note?.trim() ? { note: item.note.trim() } : {}),
      addedById: auth.user.id,
      addedByName: auth.user.fullName,
      addedAt: now,
      uploadedAt: upload.createdAt,
      uploadedById: auth.user.id,
      uploadedByName: auth.user.fullName,
    };
  });

  return { ...after, deliverables: stamped };
}

export function workDeliverablesRouter(
  db: NewsroomDatabase,
  config: AppConfig,
  HttpErrorClass: new (status: number, message: string, code?: string) => Error,
) {
  const router = Router();

  router.post('/upload', async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const auth = req.auth!;
      if (!canUploadWorkDeliverable(auth)) {
        throw new HttpErrorClass(403, 'صلاحياتك لا تسمح برفع ملفات التسليم للمهام والتكليفات', 'FORBIDDEN');
      }
      const record = await receiveWorkUpload(req, db, config.dataDir, config.mediaMaxUploadBytes, auth.user.id);
      const deliverable: TaskDeliverable = {
        id: record.id,
        kind: 'file',
        uploadId: record.id,
        url: `${WORK_FILE_URL_PREFIX}${record.id}`,
        name: record.originalName,
        mimeType: record.mimeType,
        sizeBytes: record.sizeBytes,
        uploadedAt: record.createdAt,
        uploadedById: auth.user.id,
        uploadedByName: auth.user.fullName,
        addedAt: record.createdAt,
        addedById: auth.user.id,
        addedByName: auth.user.fullName,
      };
      res.status(201).json({ success: true, deliverable });
    } catch (err) {
      if (err instanceof UploadError) return next(new HttpErrorClass(err.status, err.message));
      next(err);
    }
  });

  router.get('/files/:id', (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      const auth = req.auth!;
      const rawId = String(req.params.id || '');
      const record = /^[A-Za-z0-9_-]+$/.test(rawId) ? db.getWorkUpload(rawId) : null;
      if (!record) throw new HttpErrorClass(404, 'الملف غير موجود');

      const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
      const canAccess =
        record.uploadedBy === auth.user.id ||
        db.workEntitiesWithDeliverable(record.id).some(({ c, d }) => canRead(auth, c, d, lookup));
      if (!canAccess) throw new HttpErrorClass(404, 'الملف غير موجود');

      const filePath = path.join(uploadsDir(config.dataDir), record.storedName);
      if (!fs.existsSync(filePath)) throw new HttpErrorClass(404, 'الملف غير موجود');

      res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Cache-Control', 'private, no-store');
      const disposition = isInlineWorkMimeType(record.mimeType) ? 'inline' : 'attachment';
      res.setHeader('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(record.originalName)}`);
      res.type(record.mimeType);
      res.sendFile(filePath, { dotfiles: 'allow' });
    } catch (err) {
      next(err);
    }
  });

  return router;
}
