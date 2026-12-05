import { Router } from 'express';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { assignedWorkOnly } from '../shared/assignedWork';
import { mediaProjectInputSchema, type MediaProject } from '../shared/mediaProjects';
import { requireAuth, requirePermission } from './auth';
import type { NewsroomDatabase } from './db';
import { archiveProjectBinding, readArchiveConnection } from './mediaArchiveConnection';
import { requireModule } from './moduleAccess';
import { canRead } from './policy';

const projectKey = (userId: string) => 'mediaProjects.owner:' + userId;
const maxProjects = 40;
const parse = (value: string | null): MediaProject[] => value === null ? [] : JSON.parse(value);

export function mediaProjectsRouter(db: NewsroomDatabase) {
  const router = Router();
  router.use(requireAuth, requirePermission('media.view'), requireModule('media'), (req, res, next) => {
    res.set('Cache-Control', 'private, no-store');
    if (assignedWorkOnly(req.auth!.can)) { res.status(403).json({ error: 'صلاحيات حسابك لا تتيح مشاريع الوسائط.' }); return; }
    next();
  });
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;

  router.get('/', (req, res) => {
    res.json({ items: parse(db.getMeta(projectKey(req.auth!.user.id))) });
  });
  router.put('/:id', (req, res) => {
    const id = String(req.params.id);
    const input = mediaProjectInputSchema.safeParse(req.body);
    if (!ENTITY_ID_PATTERN.test(id) || !input.success) {
      return res.status(400).json({ error: 'راجع عنوان المشروع وتوقيت بداية ونهاية كل مقطع.' });
    }
    const auth = req.auth!;
    const key = projectKey(auth.user.id);
    const result = db.transaction(() => {
      const existing = parse(db.lockMeta(key, '[]'));
      const project = existing.find(item => item.id === id);
      if (!project && input.data.version > 0) return { status: 404, error: 'المشروع غير موجود.' } as const;
      if (project && project.version !== input.data.version) return { status: 409, error: 'تغيّر المشروع. أعد تحميل نسخته المحدّثة قبل الحفظ.' } as const;
      if (!project && existing.length >= maxProjects) return { status: 409, error: 'بلغت الحد الأقصى لعدد مشاريعك الخاصة.' } as const;
      const invalid = input.data.clips.some(clip => {
        if (clip.source === 'archive') {
          if (project?.clips.some(prior => prior.id === clip.id && prior.source === 'archive' &&
            prior.mediaId === clip.mediaId && prior.binding === clip.binding)) return false;
          const connection = readArchiveConnection(db);
          return connection.state !== 'configured' || archiveProjectBinding(connection.base) !== clip.binding;
        }
        const asset = lookup('media', clip.mediaId);
        return !asset || asset.deletedAt || !['VIDEO', 'AUDIO'].includes(asset.mediaType) ||
          !canRead(auth, 'media', asset, lookup) ||
          (Number.isFinite(asset.durationSeconds) && clip.endMs > Math.round(asset.durationSeconds * 1000));
      });
      if (invalid) return { status: 400, error: 'أحد الملفات غير متاح أو أن توقيت القص خارج مدته.' } as const;
      const saved = { ...input.data, id, version: input.data.version + 1, updatedAt: new Date().toISOString() };
      db.setMeta(key, JSON.stringify([saved, ...existing.filter(item => item.id !== id)]));
      return { status: 200, project: saved } as const;
    });
    return 'project' in result ? res.json(result.project) : res.status(result.status).json({ error: result.error });
  });
  router.delete('/:id', (req, res) => {
    const key = projectKey(req.auth!.user.id);
    const version = Number(req.query.version);
    const status = db.transaction(() => {
      const existing = parse(db.lockMeta(key, '[]'));
      const project = existing.find(item => item.id === req.params.id);
      if (!project) return 404;
      if (project.version !== version) return 409;
      db.setMeta(key, JSON.stringify(existing.filter(item => item !== project)));
      return 204;
    });
    if (status === 204) return res.status(204).end();
    return res.status(status).json({ error: status === 404 ? 'المشروع غير موجود.' : 'تغيّر المشروع قبل الحذف.' });
  });
  return router;
}
