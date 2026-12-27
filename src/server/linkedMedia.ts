import type { CollectionName } from '../shared/collections';
import type { AuthContext } from './auth';
import type { NewsroomDatabase, UploadRecord } from './db';
import { moduleAllowed } from './moduleAccess';
import { canRead } from './policy';
import { MEDIA_FILE_URL_PREFIX } from './uploads';

const SOURCES = ['news', 'productionCards', 'requests', 'bulletinStories', 'episodes'] as const;
const visibleIds = new WeakMap<AuthContext, Set<string>>();

function mediaStation(db: NewsroomDatabase, asset: { stationId?: string; ownerStationId?: string; ownerId?: string; uploadedById?: string }, fallbackUser?: string, stations?: Map<string, string | undefined>) {
  const station = asset.stationId ?? asset.ownerStationId;
  if (station != null) return station;
  const ownerId = asset.ownerId || asset.uploadedById || fallbackUser;
  if (!ownerId) return undefined;
  if (stations?.has(ownerId)) return stations.get(ownerId);
  const id = db.getRow('users', ownerId)?.d?.stationId;
  stations?.set(ownerId, id);
  return id;
}

/** The library switch leaves explicitly attached records available through readable work. */
export function linkedMediaIds(db: NewsroomDatabase, auth: AuthContext): ReadonlySet<string> {
  const cached = visibleIds.get(auth);
  if (cached) return cached;
  const ids = new Set<string>();
  const lookup = (collection: CollectionName, id: string) => db.getRow(collection, id)?.d;
  const add = (value: unknown) => {
    if (typeof value !== 'string' || !value || ids.has(value)) return;
    if (auth.moduleScopeAllowed && auth.moduleHasStationLimits?.('media')) {
      const asset = lookup('media', value);
      if (asset && !auth.moduleScopeAllowed('media', mediaStation(db, asset))) return;
    }
    ids.add(value);
  };
  for (const collection of SOURCES) {
    if (auth.moduleAllowed?.(collection === 'news' ? 'news' : collection === 'productionCards' ? 'assignments'
      : collection === 'requests' ? 'requests' : collection === 'episodes' ? 'programmes' : 'bulletins') === false) continue;
    for (const { d } of db.listCollection(collection)) {
      if (d?.deletedAt || !canRead(auth, collection, d, lookup)) continue;
      if (Array.isArray(d.mediaIds)) d.mediaIds.forEach(add);
      if (collection === 'news' && Array.isArray(d.videos)) {
        for (const video of d.videos) if (video?.kind === 'library') add(video.mediaId);
      }
      if (collection === 'requests') {
        if (Array.isArray(d.sourceMediaIds)) d.sourceMediaIds.forEach(add);
        add(d.resultMediaId);
      }
      if (collection === 'bulletinStories') {
        add(d.clipMediaId);
        if (Array.isArray(d.mediaTimeline)) for (const cue of d.mediaTimeline) {
          if (cue?.sourceId !== 'story-clip') add(cue?.sourceId);
        }
      }
      if (collection === 'episodes' && Array.isArray(d.rundown)) {
        for (const segment of d.rundown) if (Array.isArray(segment?.mediaIds)) segment.mediaIds.forEach(add);
      }
    }
  }
  visibleIds.set(auth, ids);
  return ids;
}

export function linkedMediaAsset(db: NewsroomDatabase, auth: AuthContext, id: string) {
  if (!auth.can('media.view') || !linkedMediaIds(db, auth).has(id)) return undefined;
  const asset = db.getRow('media', id)?.d;
  // Private chat-origin files retain their independent access checks.
  return asset && !asset.deletedAt && !asset.privateMessageMedia &&
    auth.moduleScopeAllowed?.('media', mediaStation(db, asset)) !== false ? asset : undefined;
}

/** Shared by file download and storage metadata. Callers require media.view. */
export function downloadableMediaUpload(db: NewsroomDatabase, auth: AuthContext, id: unknown) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const upload = db.getUpload(id);
  if (!upload || !eligibleUpload(auth, upload)) return null;
  return authorizedUpload(db, auth, upload, db.mediaUploadReferences(MEDIA_FILE_URL_PREFIX + id));
}

/** Designer copies are reusable. Only import station-owned, active library media. */
export function studioMediaUpload(db: NewsroomDatabase, auth: AuthContext, id: string,
  asset: import('../types').MediaAsset & { ownerStationId?: string }) {
  const upload = db.getUpload(id);
  if (!upload || upload.scope !== 'media') return null;
  const station = mediaStation(db, asset, upload.uploadedBy);
  if (!station || station !== auth.user.stationId || (asset.ownerStationId && asset.ownerStationId !== station) ||
      (Array.isArray(auth.user.stationScopeIds) && !auth.user.stationScopeIds.includes(station)) ||
      !moduleAllowed(auth, 'media', station)) return null;
  const references = db.mediaUploadReferences(MEDIA_FILE_URL_PREFIX + id);
  if (!authorizedUpload(db, auth, upload, references)) return null;
  const active = references.filter(ref => !ref.deleted && !ref.trashed).map(ref => ref.media);
  return active.some(item => item.id === asset.id) ? { upload, active } : null;
}

/** Request-scoped reads only. Do not retain effective access between requests. */
export function downloadableMediaUploads(db: NewsroomDatabase, auth: AuthContext, ids: string[]) {
  const uploads = db.uploadsFor(ids);
  const urls = [...uploads.values()].filter(upload => eligibleUpload(auth, upload)).map(upload => MEDIA_FILE_URL_PREFIX + upload.id);
  const references = db.mediaUploadReferencesFor(urls);
  const stations = new Map<string, string | undefined>();
  const allowed = new Map<string, UploadRecord>();
  for (const id of ids) {
    const upload = uploads.get(id);
    if (upload && eligibleUpload(auth, upload) && authorizedUpload(db, auth, upload, references.get(MEDIA_FILE_URL_PREFIX + id) ?? [], stations)) {
      allowed.set(id, upload);
    }
  }
  return allowed;
}

function eligibleUpload(auth: AuthContext, upload: UploadRecord) {
  return upload.scope !== 'chat' && (upload.scope !== 'legacy' || upload.uploadedBy === auth.user.id);
}

function authorizedUpload(db: NewsroomDatabase, auth: AuthContext, upload: UploadRecord,
  references: ReturnType<NewsroomDatabase['mediaUploadReferences']>, stations?: Map<string, string | undefined>) {
  const active = references.filter(ref => !ref.deleted && !ref.trashed);
  if (!active.length && references.length) return null;
  if (!moduleAllowed(auth, 'media')) {
    return active.some(ref => !!linkedMediaAsset(db, auth, ref.media.id)) ? upload : null;
  }
  if (auth.moduleHasStationLimits?.('media')) {
    const allowed = active.length
      ? active.some(ref => moduleAllowed(auth, 'media', mediaStation(db, ref.media, upload.uploadedBy, stations)))
      : moduleAllowed(auth, 'media', mediaStation(db, {}, upload.uploadedBy, stations));
    if (!allowed) return null;
  }
  return upload;
}
