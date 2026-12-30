import fs from 'fs';
import path from 'path';
import type { IncomingHttpHeaders } from 'node:http';
import type { Readable } from 'node:stream';
import { newId } from '../shared/ids';
import type { NewsroomDatabase, UploadRecord } from './db';
import { logger } from './logger';
import { uploadSignatureMatches } from './uploadIntegrity';

/** Accepted media types and the extension used on disk. SVG/HTML are refused (script-capable). */
export const ALLOWED_UPLOAD_TYPES: Record<string, string> = {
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
  'audio/aac': 'aac',
  'audio/mp4': 'm4a',
  'audio/x-m4a': 'm4a',
  'application/pdf': 'pdf',
};

export const MEDIA_FILE_URL_PREFIX = '/api/v1/media/files/';

export { drainRequestBody, sendErrorAfterDrain } from './requestBody';

export class UploadError extends Error {
  constructor(public status: number, message: string, public code?: 'STORAGE_FOLDER_WRITE_DENIED' | 'STORAGE_FOLDER_PREPARE_FAILED' | 'UPLOAD_FOLDER_INVALID') {
    super(message);
  }
}

export async function validateUploadSignature(file: string, mimeType: string, size: number): Promise<void> {
  await assertSafeUploadContent(file, size);
  if (!await uploadSignatureMatches(file, mimeType, size)) {
    throw new UploadError(415, 'محتوى الملف لا يطابق نوعه المعلن');
  }
}

export interface StagedUploadPersistence {
  stagingDirectory: string;
  commit(record: UploadRecord, sourcePath: string): Promise<UploadRecord>;
}

export function uploadsDir(dataDir: string) {
  return path.join(dataDir, 'uploads');
}

export async function assertSafeUploadContent(filePath: string, size: number): Promise<void> {
  if (size <= 0) return;
  let fd: fs.promises.FileHandle;
  try {
    fd = await fs.promises.open(filePath, 'r');
  } catch {
    throw new UploadError(500, 'تعذر فحص الملف');
  }
  try {
    const head = Buffer.alloc(Math.min(512, size));
    const { bytesRead } = await fd.read(head, 0, head.length, 0);
    const snippet = head.subarray(0, bytesRead).toString('utf8').replace(/^\uFEFF/, '').trimStart();
    if (/^(?:<!doctype|<html\b|<svg\b|<script\b|<\?xml\b)/i.test(snippet)) {
      throw new UploadError(415, 'محتوى الملف غير مسموح');
    }
  } finally {
    await fd.close().catch(() => undefined);
  }
}

/**
 * Streams the raw request body to disk (never buffered in memory), enforcing
 * the size limit while bytes arrive. The file becomes visible only once complete.
 * The caller handles draining when sending an error response.
 */
export function receiveUpload(req: Readable & { headers: IncomingHttpHeaders }, db: NewsroomDatabase, dataDir: string, maxBytes: number, userId: string, options: { allowed?: Record<string, string>; scope?: 'chat'; persistence?: StagedUploadPersistence } = {}): Promise<UploadRecord> {
  return receiveStagedUpload(req, dataDir, maxBytes, userId, { ...options, prefix: 'upl', insert: (record) => db.insertUpload(record) });
}

export function receiveStagedUpload(
  req: Readable & { headers: IncomingHttpHeaders }, dataDir: string, maxBytes: number, userId: string,
  options: { prefix: 'upl' | 'wupl'; allowed?: Record<string, string>; scope?: 'chat'; persistence?: StagedUploadPersistence; insert: (record: UploadRecord) => void },
): Promise<UploadRecord> {
  const allowed = options.allowed ?? ALLOWED_UPLOAD_TYPES;
  const mimeType = String(req.headers['content-type'] || '').split(';')[0].trim().toLowerCase();
  const ext = Object.prototype.hasOwnProperty.call(allowed, mimeType) ? allowed[mimeType] : undefined;
  if (!ext) {
    return Promise.reject(new UploadError(415, 'نوع الملف غير مدعوم'));
  }

  const declared = Number(req.headers['content-length']);
  if (Number.isFinite(declared) && declared > maxBytes) {
    return Promise.reject(new UploadError(413, 'حجم الملف أكبر من الحد المسموح'));
  }

  let originalName = 'file';
  try {
    originalName = decodeURIComponent(String(req.headers['x-file-name'] || 'file'));
  } catch {
    // keep default
  }
  originalName = path.basename(originalName).replace(/[\u0000-\u001f]/g, '').slice(0, 200) || 'file';

  const dir = options.persistence?.stagingDirectory ?? uploadsDir(dataDir);
  fs.mkdirSync(dir, { recursive: true });
  const id = newId(options.prefix);
  const storedName = `${id}.${ext}`;
  const finalPath = path.join(dir, storedName);
  const tempPath = `${finalPath}.part`;

  return new Promise<UploadRecord>((resolve, reject) => {
    let size = 0;
    let failed: UploadError | undefined;
    let created = false;
    const out = fs.createWriteStream(tempPath, { flags: 'wx' });
    out.once('open', () => { created = true; });
    const clean = (file: string) => fs.promises.rm(file, { force: true }).catch((err) => {
      logger.warn('could not clean unregistered upload file', { id, error: String(err) });
    });

    const fail = (err: UploadError) => {
      if (failed) return;
      failed = err;
      req.unpipe(out);
      out.destroy();
    };

    req.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) fail(new UploadError(413, 'حجم الملف أكبر من الحد المسموح'));
    });
    req.on('aborted', () => fail(new UploadError(400, 'انقطع رفع الملف')));
    req.on('error', () => fail(new UploadError(502, 'انقطع نقل الملف من المصدر')));
    // Imported streams may close without an HTTP abort or an error.
    const interrupted = () => {
      if (!req.readableEnded) fail(new UploadError(400, 'انقطع رفع الملف'));
    };
    req.once('close', interrupted);
    out.on('error', (err) => {
      if (failed) return;
      logger.error('upload write failed', { error: String(err) });
      fail(new UploadError(500, 'تعذر حفظ الملف'));
    });
    out.on('close', async () => {
      if (failed || size === 0) {
        // Wait for the file handle to close before removing our own partial file.
        // An exclusive open failure may mean another transfer owns this name.
        if (created) await clean(tempPath);
        return reject(failed ?? new UploadError(400, 'الملف فارغ'));
      }
      const record: UploadRecord = {
        id,
        storedName,
        originalName,
        mimeType,
        sizeBytes: size,
        uploadedBy: userId,
        ...(options.prefix === 'upl' && { scope: options.scope ?? 'media' }),
        createdAt: new Date().toISOString(),
      };
      let moved = false;
      try {
        if ((Number.isFinite(declared) && size !== declared) || (await fs.promises.stat(tempPath)).size !== size) {
          throw new UploadError(400, 'حجم الملف المستلم غير مطابق');
        }
        await validateUploadSignature(tempPath, mimeType, size);
        if (options.persistence) {
          const stored = await options.persistence.commit(record, tempPath);
          await clean(tempPath);
          return resolve(stored);
        }
        fs.renameSync(tempPath, finalPath);
        moved = true;
        options.insert(record);
        resolve(record);
      } catch (err) {
        await clean(moved ? finalPath : tempPath);
        reject(err instanceof UploadError ? err : new UploadError(500, 'تعذر حفظ الملف'));
      }
    });
    if (req.closed && !req.readableEnded) interrupted();
    else req.pipe(out);
  });
}

/** Removes an upload's file and row (used when its media record is deleted). */
export function removeUpload(db: NewsroomDatabase, dataDir: string, uploadId: string) {
  const record = db.getUpload(uploadId);
  if (!record) return;
  // Brought in from Dropbox/Drive/the shared folder: nothing on the server's disk.
  if (!record.storedName) return db.deleteUpload(uploadId);
  db.deleteUpload(uploadId);
  db.afterCommit(() => fs.rm(path.join(uploadsDir(dataDir), record.storedName), { force: true }, (err) => {
    if (err) logger.warn('failed to delete upload file', { id: uploadId, error: String(err) });
  }));
}

/** Remove only Madar's own upload and records once library and message references are gone. */
export function removeUnreferencedMediaUpload(db: NewsroomDatabase, dataDir: string, uploadId: string) {
  const upload = db.getUpload(uploadId);
  if (!upload || upload.scope === 'chat' || db.messagesWithUpload(uploadId).length) return;
  if (db.mediaUploadReferences(`${MEDIA_FILE_URL_PREFIX}${uploadId}`).some(ref => !ref.deleted)) return;
  removeUpload(db, dataDir, uploadId);
}

/** A new upload can be previewed before attachment. A removed library upload cannot. */
export function mediaUploadIsTrashed(db: NewsroomDatabase, uploadId: string): boolean {
  const references = db.mediaUploadReferences(`${MEDIA_FILE_URL_PREFIX}${uploadId}`);
  return references.length > 0 && references.every(ref => ref.deleted || ref.trashed);
}

/** Extracts the upload id referenced by a media record, if it points to an uploaded file. */
export function uploadIdFromMedia(media: any): string | null {
  for (const candidate of [media?.url, media?.fileUrl]) {
    if (typeof candidate === 'string' && candidate.startsWith(MEDIA_FILE_URL_PREFIX)) {
      const id = candidate.slice(MEDIA_FILE_URL_PREFIX.length).split(/[?#]/)[0];
      if (/^[A-Za-z0-9_\-]+$/.test(id)) return id;
    }
  }
  return null;
}
