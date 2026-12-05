import { Router } from 'express';
import { ENTITY_ID_PATTERN, type CollectionName } from '../shared/collections';
import { assignedWorkOnly } from '../shared/assignedWork';
import { mediaProjectInputSchema, type MediaProject, type MediaProjectClip } from '../shared/mediaProjects';
import { requireAuth, requirePermission } from './auth';
import type { NewsroomDatabase } from './db';
import { archiveProjectBinding, archiveRequest, readArchiveConnection } from './mediaArchiveConnection';
import { requireModule } from './moduleAccess';
import { canRead } from './policy';

const projectKey = (userId: string) => 'mediaProjects.owner:' + userId;
const maxProjects = 40;
const parse = (value: string | null): MediaProject[] => value === null ? [] : JSON.parse(value);
type ArchiveClip = Extract<MediaProjectClip, { source: 'archive' }>;
const unchanged = (clip: MediaProjectClip, project?: MediaProject) => project?.clips.some(previous =>
  previous.id === clip.id && previous.source === clip.source && previous.mediaId === clip.mediaId &&
  previous.startMs === clip.startMs && previous.endMs === clip.endMs &&
  (clip.source !== 'archive' || (previous.source === 'archive' && previous.binding === clip.binding)));

async function availableArchiveClips(db: NewsroomDatabase, userId: string, clips: readonly ArchiveClip[]) {
  if (!clips.length) return true;
  const connection = readArchiveConnection(db);
  if (connection.state !== 'configured' || clips.some(clip => clip.binding !== archiveProjectBinding(connection.base))) return false;
  const ids = [...new Set(clips.map(clip => clip.mediaId))];
  const signal = AbortSignal.timeout(20_000);
  try {
    for (let start = 0; start < ids.length; start += 4) {
      const results = await Promise.all(ids.slice(start, start + 4).map(async id => {
        const res = await archiveRequest(connection, userId, '/materials/' + encodeURIComponent(id) + '/availability', { signal });
        if (!res.ok) { await res.body?.cancel(); return false; }
        return (await res.json()).canPlay === true;
      }));
      if (results.some(result => !result)) return false;
    }
    return true;
  } catch { return false; }
}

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
  router.put('/:id', async (req, res) => {
    const id = String(req.params.id);
    const input = mediaProjectInputSchema.safeParse(req.body);
    if (!ENTITY_ID_PATTERN.test(id) || !input.success) {
      return res.status(400).json({ error: 'راجع عنوان المشروع وتوقيت بداية ونهاية كل مقطع.' });
    }
    const auth = req.auth!;
    const key = projectKey(auth.user.id);
    const snapshot = parse(db.getMeta(key)).find(item => item.id === id);
    const incoming = input.data.clips.filter((clip): clip is ArchiveClip => clip.source === 'archive' && !unchanged(clip, snapshot));
    if ((snapshot?.version ?? 0) === input.data.version && !await availableArchiveClips(db, auth.user.id, incoming)) {
      return res.status(400).json({ error: 'تعذّر التحقق من توفر أحد مقاطع الأرشيف أو من صلاحية تشغيله.' });
    }
    const result = db.transaction(() => {
      const existing = parse(db.lockMeta(key, '[]'));
      const project = existing.find(item => item.id === id);
      if (!project && input.data.version > 0) return { status: 404, error: 'المشروع غير موجود.' } as const;
      if (project && project.version !== input.data.version) return { status: 409, error: 'تغيّر المشروع. أعد تحميل نسخته المحدّثة قبل الحفظ.' } as const;
      if (!project && existing.length >= maxProjects) return { status: 409, error: 'بلغت الحد الأقصى لعدد مشاريعك الخاصة.' } as const;
      const invalid = input.data.clips.some(clip => {
        if (unchanged(clip, project)) return false;
        if (clip.source === 'archive') {
          const connection = readArchiveConnection(db);
          return !incoming.includes(clip) || connection.state !== 'configured' || archiveProjectBinding(connection.base) !== clip.binding;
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
