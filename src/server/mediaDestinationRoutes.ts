import { Router, type Request } from 'express';
import type { AuditLog, User } from '../types';
import { buildAuthContext, requirePermission } from './auth';
import { requireModule } from './moduleAccess';
import { departmentsOf } from '../shared/departments';
import type { NewsroomDatabase } from './db';
import type { ResumableDestination } from './resumableUploads';
import { MEDIA_FILE_URL_PREFIX, receiveUpload, UploadError } from './uploads';
import type { AppConfig } from './config';
import { mediaUploadPersistence, mimeForName } from './storage';
import {
  accessibleDestinations, changeDestination, destinationAuditEntity, destinationKinds, destinationBinding, destinationFile, destinationPath, downloadDestination, listDestination, streamDestination,
  requireDestination, updateDestinationWatch, uploadToDestination, watchedFolders, type DestinationKind, type DestinationRecipient,
} from './mediaDestinations';

type Audit = (actor: Pick<User, 'id' | 'fullName' | 'role'>, action: string, entity: string,
  id: string, severity: string, details: string, ip?: string) => void;
const activityName = (folder: string, file: unknown) => [folder, String(file)].filter(Boolean).join('/');

const root = '/api/v1/storage/destinations';

export function destinationDownloadUrl(id: string, folder: string, name: string) {
  return root + '/' + encodeURIComponent(id) + '/download?' + new URLSearchParams({ folder, name });
}

export function destinationUploadHooks(db: NewsroomDatabase, audit: Audit) {
  return {
    choose(req: Request): ResumableDestination | undefined {
      const choice = req.body?.destination;
      if (choice === undefined) return undefined;
      const d = requireDestination(db, req.auth!, choice?.id, true);
      return { id: d.id, folder: destinationPath(choice?.folder), binding: destinationBinding(d) };
    },
    async complete(choice: ResumableDestination, req: Request, record: import('./db').UploadRecord, localFile: string) {
      const d = requireDestination(db, req.auth!, choice.id, true);
      if (destinationBinding(d) !== choice.binding) throw new UploadError(409, 'تغيّرت وجهة الرفع. ابدأ رفع الملف إلى الوجهة الجديدة.');
      const name = await uploadToDestination(d, choice.folder, localFile, record.originalName);
      audit(req.auth!.user, 'STORAGE_FILE_UPLOAD', destinationAuditEntity, d.id, 'INFO', activityName(choice.folder, name), req.ip);
      return destinationDownloadUrl(d.id, choice.folder, name);
    },
  };
}

export function mediaDestinationRouter(db: NewsroomDatabase, config: AppConfig, audit: Audit) {
  const router = Router();
  router.use(requirePermission('media.view'), requireModule('media'), (_req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    next();
  });
  router.get('/', (req, res) => {
    const auth = req.auth!;
    res.json({ data: accessibleDestinations(db, auth).map(d => ({
      id: d.id, label: d.label, provider: d.provider, stationId: d.stationId,
      writable: d.writable === true && auth.can('media.upload') && auth.moduleAllowsNewWork('media', d.stationId),
    })) });
  });
  router.get('/:id', async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    const folder = destinationPath(req.query.folder ?? '');
    const entries = await listDestination(d, folder);
    res.json({ data: { entries, watches: watchedFolders(db, req.auth!.user.id, d.id) } });
  });
  router.get('/:id/activity', requirePermission('system.settings'), (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    const rows = db.listCollection('auditLogs').map(row => row.d as AuditLog)
      .filter(row => row.targetEntity === destinationAuditEntity && row.targetId === d.id)
      .slice(0, 200).map(row => ({ id: row.id, employee: row.userName, action: row.actionType, file: row.details, at: row.timestamp }));
    res.json({ data: rows });
  });
  router.get('/:id/download', async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    const folder = destinationPath(req.query.folder ?? '');
    await downloadDestination(d, folder, req.query.name, res);
    audit(req.auth!.user, 'STORAGE_FILE_DOWNLOAD', destinationAuditEntity, d.id, 'INFO', activityName(folder, req.query.name), req.ip);
  });
  router.post('/:id/import', requirePermission('media.upload'), async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id);
    if (!req.auth!.moduleAllowsNewWork('media', d.stationId)) throw new UploadError(403, 'إضافة مواد جديدة متوقفة في هذه المحطة');
    const folder = destinationPath(req.body?.folder);
    const entry = await destinationFile(d, folder, req.body?.name);
    const mimeType = mimeForName(entry.name);
    if (!mimeType) throw new UploadError(415, 'نوع الملف غير مدعوم في المكتبة');
    const stream = Object.assign(streamDestination(d, folder, entry), {
      headers: { 'content-type': mimeType, 'content-length': String(entry.size), 'x-file-name': encodeURIComponent(entry.name) },
    });
    const record = await receiveUpload(stream, db, config.dataDir, config.mediaMaxUploadBytes, req.auth!.user.id, {
      persistence: mediaUploadPersistence(db, config),
    }).catch(error => {
      stream.destroy();
      throw error;
    });
    audit(req.auth!.user, 'STORAGE_FILE_IMPORT', destinationAuditEntity, d.id, 'INFO', activityName(folder, entry.name), req.ip);
    res.status(201).json({ data: {
      id: record.id, url: MEDIA_FILE_URL_PREFIX + record.id, mimeType: record.mimeType,
      sizeBytes: record.sizeBytes, originalName: record.originalName,
    } });
  });
  router.post('/:id/entry', async (req, res) => {
    const d = requireDestination(db, req.auth!, req.params.id, true);
    const { operation, name, nextName, nextFolder, folder } = req.body ?? {};
    if (operation !== 'mkdir' && !req.auth!.can('media.delete')) throw new UploadError(403, 'صلاحية إدارة ملفات الوجهة مطلوبة');
    const parent = destinationPath(folder);
    await changeDestination(d, parent, operation, name, nextName, nextFolder);
    const action = operation === 'mkdir' ? 'STORAGE_FOLDER_CREATED' : operation === 'rename-file' ? 'STORAGE_FILE_RENAMED' :
      operation === 'move-file' ? 'STORAGE_FILE_MOVED' : operation === 'delete-file' ? 'STORAGE_FILE_DELETED' : 'STORAGE_FOLDER_REMOVED';
    const source = activityName(parent, name);
    const details = operation === 'rename-file' ? source + ' → ' + activityName(parent, nextName) :
      operation === 'move-file' ? source + ' → ' + activityName(destinationPath(nextFolder), name) : source;
    audit(req.auth!.user, action, destinationAuditEntity, d.id, operation === 'delete-file' || operation === 'remove-empty-folder' ? 'WARNING' : 'INFO', details, req.ip);
    res.json({ data: true });
  });
  router.put('/:id/watch', async (req, res) => {
    const auth = req.auth!;
    const d = requireDestination(db, auth, req.params.id);
    const { folder, enabled, recipient, kind } = req.body ?? {};
    if (typeof enabled !== 'boolean') throw new UploadError(400, 'حالة المتابعة غير صالحة');
    if (kind !== undefined && !destinationKinds.includes(kind as DestinationKind)) {
      throw new UploadError(400, 'نوع الملفات المطلوب متابعته غير صالح');
    }
    let target: DestinationRecipient | undefined;
    if (recipient !== undefined && enabled) {
      if (!auth.can('system.settings')) throw new UploadError(403, 'تحتاج إلى صلاحية إدارة النظام لتوجيه التنبيه');
      if (!['user', 'department'].includes(recipient?.type) || typeof recipient?.id !== 'string' || !recipient.id || recipient.id.length > 120) {
        throw new UploadError(400, 'حدد موظفًا أو قسمًا صالحًا');
      }
      if (recipient.type === 'user') {
        const user = db.getRow('users', recipient.id)?.d;
        if (!user || user.isActive === false || user.deletedAt ||
            !accessibleDestinations(db, buildAuthContext(db, user, 'storage-watch')).some(item => item.id === d.id)) {
          throw new UploadError(400, 'الموظف لا يستطيع الوصول إلى هذه الوجهة');
        }
      } else {
        const department = departmentsOf(db.getRow('settings', 'singleton')?.d)
          .find(item => !item.archived && item.id === recipient.id);
        if (!department || (department.stationIds?.length && !department.stationIds.includes(d.stationId))) {
          throw new UploadError(400, 'القسم غير متاح في محطة هذه الوجهة');
        }
      }
      target = { type: recipient.type, id: recipient.id };
    }
    await updateDestinationWatch(db, d, auth.user.id, destinationPath(folder), enabled, target, kind as DestinationKind | undefined);
    res.json({ data: true });
  });
  router.use((error: unknown, _req: Request, res: import('express').Response, next: import('express').NextFunction) => {
    if (!(error instanceof UploadError) || res.headersSent) { next(error); return; }
    res.status(error.status).json({ error: error.message });
  });
  return router;
}
