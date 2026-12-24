import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import type { Request } from 'express';
import type { MediaStoragePlace } from '../shared/storage';
import type { NewsroomDatabase, UploadRecord } from './db';
import {
  accessibleDestinations, allMediaDestinations, destinationBinding, destinationFile, type MediaDestination,
  streamDestination, uploadToDestination,
} from './mediaDestinations';
import { safeFileName } from '../shared/storage';
import { nativeStoragePrefix, publicStorageAccounts } from './mediaStorageAccounts';
import { readNativeDestination, thumbnailNativeDestination } from './nativeMediaDestination';
import { sha256Of } from './uploadIntegrity';
import { MEDIA_FILE_URL_PREFIX, UploadError } from './uploads';
import type { User } from '../types';

const metadataPrefix = 'storage.upload.destination.';
const key = (id: string) => metadataPrefix + id;
export interface MediaDestinationReference {
  id: string;
  folder: string;
  requestedFolder?: string;
  stationId?: string;
  binding: string;
  name: string;
}

export function registerManagedDestination(db: NewsroomDatabase, record: UploadRecord, reference: MediaDestinationReference, catalogOwner?: User, discovered = false) {
  db.transaction(() => {
    db.insertUpload({ ...record, localEvicted: true, remotePrimary: true });
    db.setMeta(key(record.id), JSON.stringify(reference));
    if (catalogOwner) {
      const id = 'media-' + record.id;
      const type = record.mimeType.split('/')[0];
      const mediaType = type === 'application' ? 'DOCUMENT' : type.toUpperCase();
      const url = MEDIA_FILE_URL_PREFIX + record.id;
      db.writeRow('media', id, {
        id, title: record.originalName, originalName: record.originalName, fileName: record.originalName,
        fileSize: record.sizeBytes, fileSizeBytes: record.sizeBytes, mimeType: record.mimeType, mediaType, url,
        createdAt: record.createdAt, uploadedAt: record.createdAt, ownerId: catalogOwner.id, ownerName: catalogOwner.fullName, uploadedById: catalogOwner.id,
        uploadedByName: discovered ? 'ملف خارجي · متابعة المجلد' : catalogOwner.fullName, stationId: catalogOwner.stationId, rights: { status: 'UNKNOWN' },
        ...(mediaType === 'VIDEO' && { videoStatus: 'RAW' }),
      }, db.positionBounds('media').min - 1, catalogOwner.id);
    }
  });
}

export function managedMediaReference(db: NewsroomDatabase, record: UploadRecord) {
  const value = record.remotePrimary ? db.getMeta(key(record.id)) : null;
  return value ? JSON.parse(value) as MediaDestinationReference : undefined;
}

export function managedPaths(db: NewsroomDatabase, destination: MediaDestination, source: string, folder: boolean) {
  const bindings = new Map(allMediaDestinations(db)
    .filter(item => item.provider === destination.provider && item.remote === destination.remote)
    .map(item => [item.id, { binding: destinationBinding(item), root: item.root }]));
  const normalize = destination.provider === 'dropbox' || destination.provider === 'smb'
    ? (path: string) => path.normalize('NFC').toLowerCase()
    : (path: string) => path;
  const compareSource = normalize([destination.root, source].filter(Boolean).join('/'));
  return db.listMetadataWithPrefix(metadataPrefix).flatMap(record => {
    const reference = JSON.parse(record.value) as MediaDestinationReference;
    const account = bindings.get(reference.id);
    if (!account || account.binding !== reference.binding) return [];
    const path = [reference.folder, reference.name].filter(Boolean).join('/');
    const fullPath = normalize([account.root, path].filter(Boolean).join('/'));
    return (folder ? fullPath.startsWith(compareSource + '/') : fullPath === compareSource) ? [{ key: record.key, path, reference }] : [];
  });
}

export function managedNamesInFolder(db: NewsroomDatabase, destination: MediaDestination, folder: string) {
  const binding = destinationBinding(destination);
  return new Set(db.listMetadataWithPrefix(metadataPrefix).flatMap(({ value }) => {
    const reference = JSON.parse(value) as MediaDestinationReference;
    return reference.id === destination.id && reference.binding === binding && reference.folder === folder ? [reference.name] : [];
  }));
}

export function relocateManagedPaths(db: NewsroomDatabase, items: ReturnType<typeof managedPaths>, source: string, target: string) {
  const depth = source.split('/').length;
  db.transaction(() => {
    for (const item of items) {
      const suffix = item.path.split('/').slice(depth);
      const segments = [...target.split('/'), ...suffix];
      const name = segments.pop()!;
      const moved = { ...item.reference, folder: segments.join('/'), name };
      db.setMeta(item.key, JSON.stringify(moved));
    }
  });
}

export function mediaDestinationPlace(db: NewsroomDatabase, destination: MediaDestination, folder = '', name = ''): MediaStoragePlace {
  const account = destination.remote.startsWith(nativeStoragePrefix)
    ? publicStorageAccounts(db).find(item => item.remote === destination.remote)?.label : destination.remote;
  return {
    provider: destination.provider, account: account || destination.label, destination: destination.label,
    path: [destination.root, folder, name].filter(Boolean).join('/') || '/',
  };
}

function allowedDestination(db: NewsroomDatabase, req: Request, reference: MediaDestinationReference) {
  return req.auth && accessibleDestinations(db, req.auth)
    .find(d => d.id === reference.id && destinationBinding(d) === reference.binding);
}

export function managedMediaPlace(db: NewsroomDatabase, req: Request, record: UploadRecord, reference = managedMediaReference(db, record)) {
  const destination = reference && allowedDestination(db, req, reference);
  return reference && destination ? mediaDestinationPlace(db, destination, reference.folder, reference.name) : undefined;
}

/** The same binding and station permissions as opening a managed file. */
export async function managedMediaThumbnail(db: NewsroomDatabase, req: Request, reference: MediaDestinationReference) {
  const destination = allowedDestination(db, req, reference);
  if (!destination) throw new UploadError(404, 'وجهة تخزين الملف غير متاحة لحسابك أو تغيّر إعدادها');
  if (!destination.remote.startsWith(nativeStoragePrefix)) return null;
  return thumbnailNativeDestination(db, destination, reference.folder, reference.name).catch(() => null);
}

export async function commitManagedMedia(db: NewsroomDatabase, destination: MediaDestination, folder: string, localFile: string, record: UploadRecord) {
  const name = safeFileName(record.id + '-' + record.originalName);
  try {
    return await uploadToDestination(destination, folder, localFile, name, db);
  } catch (error) {
    // A provider may already have committed the bytes when its response was lost.
    const entry = await destinationFile(destination, folder, name, db).catch(() => undefined);
    if (entry?.size === record.sizeBytes) {
      const sameBytes = await Promise.all([
        sha256Of(createReadStream(localFile)),
        sha256Of(streamDestination(destination, folder, entry, db)),
      ]).then(([local, remote]) => local === remote).catch(() => false);
      if (sameBytes) return entry.name;
    }
    throw error;
  }
}

/** Authorized requests use the station policy; trusted backup jobs use the stored binding. */
export async function accessManagedMedia(db: NewsroomDatabase, record: UploadRecord, reference: MediaDestinationReference, range?: string, req?: Request) {
  const destination = req ? allowedDestination(db, req, reference) : allMediaDestinations(db)
    .find(d => d.id === reference.id && destinationBinding(d) === reference.binding);
  if (!destination) throw new UploadError(404, 'وجهة تخزين الملف غير متاحة لحسابك أو تغيّر إعدادها');
  const { folder, name } = reference;
  if (destination.remote.startsWith(nativeStoragePrefix)) {
    return readNativeDestination(db, destination, folder, name, range);
  }
  const entry = await destinationFile(destination, folder, name, db);
  if (entry.size !== record.sizeBytes) throw new UploadError(409, 'تغيّر الملف في وجهة التخزين');
  const body = req?.method === 'HEAD' ? null : Readable.toWeb(streamDestination(destination, folder, entry, db)) as ReadableStream;
  return new Response(body, { headers: { 'Content-Length': String(entry.size) } });
}
