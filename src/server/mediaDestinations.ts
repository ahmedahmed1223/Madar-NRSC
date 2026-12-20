import { createReadStream, promises as fs } from 'node:fs';
import { sha256Of } from './uploadIntegrity';
import { nativeStoragePrefix } from './mediaStorageAccounts';
import { listNativeDestination, findNativeDestinationEntry, uploadNativeDestination, readNativeDestination, changeNativeDestination, repairNativeDriveRoot, prepareNativeDestinationFolder } from './nativeMediaDestination';
import { watchWordHits } from '../shared/notifications';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Response } from 'express';
import { createHash } from 'node:crypto';
import { buildAuthContext, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { UploadError, ALLOWED_UPLOAD_TYPES } from './uploads';
import { managedNamesInFolder, registerManagedDestination } from './managedMediaDestination';
import { writeNotification } from './notifications';
import { stationGroupsOf, stationsOf, stationScope } from '../shared/stations';
import { ALL_STORAGE_STATIONS, safeFileName, storageDestinationServesStation, STORAGE_DESTINATION_PROVIDERS, type StorageDestinationProvider, type MediaUploadDefaultScope, type StorageDestinationScope } from '../shared/storage';
import { findUserRole } from '../shared/rbac';
import { observedTarget, observeStorage } from './integrationHealth';

const exec = promisify(execFile);
const configuredKey = 'storage.destinations.configured';
const watchKey = 'storage.destinations.watches';
export const destinationAuditEntity = 'MEDIA_DESTINATION';
const identifier = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;

export interface MediaDestination extends StorageDestinationScope {
  id: string;
  label: string;
  provider: StorageDestinationProvider;
  writable?: boolean;
  remote: string;
  root: string;
  uploadBase?: string;
  editRevision?: string;
  uploadDefault?: MediaUploadDefaultScope;
  uploadDepartmentId?: string;
}
export interface DestinationEntry { name: string; folder: boolean; size: number; modifiedAt: string; ambiguous?: boolean; readOnly?: boolean }
export const destinationKinds = ['video', 'audio', 'image', 'document'] as const;
export type DestinationKind = (typeof destinationKinds)[number];
const extensions: Record<DestinationKind, Set<string>> = {
  video: new Set(['mp4', 'mov', 'mxf', 'mkv', 'avi', 'webm', 'mpeg', 'mpg', 'm4v']),
  audio: new Set(['mp3', 'aac', 'm4a', 'wav', 'ogg', 'opus', 'flac']),
  image: new Set(['jpg', 'jpeg', 'png', 'webp', 'gif', 'tif', 'tiff', 'heic']),
  document: new Set(['pdf', 'doc', 'docx', 'xls', 'xlsx', 'csv', 'txt']),
};
export interface DestinationRecipient { type: 'user' | 'department'; id: string }
interface Watch { catalog?: boolean; userId: string; recipient?: DestinationRecipient; kind?: DestinationKind; keywords?: string[]; includeUpdates?: boolean; versions?: Record<string, string>; destinationId: string; path: string; binding: string; seen: string[] }

export function destinationPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 1024 || /[\\:\u0000-\u001f]/.test(value) ||
      (value !== '' && value.split('/').some(part => !part || part === '.' || part === '..'))) {
    throw new UploadError(400, 'مسار المجلد أو الملف غير صالح');
  }
  return value;
}

export function configuredMediaDestinations(raw = process.env.MADAR_MEDIA_DESTINATIONS): MediaDestination[] {
  if (!raw) return [];
  const rows: unknown = JSON.parse(raw);
  if (!Array.isArray(rows) || rows.length > 40) throw new Error('Invalid MADAR_MEDIA_DESTINATIONS');
  const ids = new Set<string>();
  return rows.map((value: MediaDestination) => {
    if (!value || typeof value.id !== 'string' || !identifier.test(value.id) || ids.has(value.id) ||
      typeof value.remote !== 'string' || !identifier.test(value.remote) ||
      !Object.hasOwn(STORAGE_DESTINATION_PROVIDERS, value.provider) || typeof value.label !== 'string' || !value.label.trim() ||
      value.label.length > 100 || typeof value.stationId !== 'string' || !value.stationId.trim() ||
      (value.writable !== undefined && typeof value.writable !== 'boolean')) throw new Error('Invalid media destination configuration');
    if (value.stationId !== ALL_STORAGE_STATIONS && value.excludedStationIds !== undefined) throw new Error('Invalid media station exclusions');
    for (const values of [value.excludedStationIds, value.excludedRoleIds]) {
      if (values !== undefined && (!Array.isArray(values) ||
        values.length > 200 || values.some(id => typeof id !== 'string' || !id || id.length > 160))) {
        throw new Error('Invalid media destination exclusions');
      }
    }
    if ((value.uploadDefault !== undefined && (!value.writable || value.stationId === ALL_STORAGE_STATIONS ||
      !['station', 'department'].includes(value.uploadDefault))) ||
      (value.uploadDefault === 'department' && (typeof value.uploadDepartmentId !== 'string' || !value.uploadDepartmentId)) ||
      (value.uploadDefault !== 'department' && value.uploadDepartmentId !== undefined)) {
      throw new Error('Invalid media destination upload default');
    }
    destinationPath(value.root);
    if (value.uploadBase !== undefined) {
      if (value.provider !== 'dropbox' || !value.remote.startsWith(nativeStoragePrefix)) throw new Error('Invalid Dropbox upload folder');
      destinationPath(value.uploadBase);
    }
    ids.add(value.id);
    return value;
  });
}

export function databaseMediaDestinations(db: NewsroomDatabase): MediaDestination[] {
  return configuredMediaDestinations(db.getMeta(configuredKey) ?? '');
}

export function allMediaDestinations(db: NewsroomDatabase) {
  const server = configuredMediaDestinations();
  const ids = new Set(server.map(item => item.id));
  return [...server, ...databaseMediaDestinations(db).filter(item => !ids.has(item.id))];
}

export function storeMediaDestinations(db: NewsroomDatabase, update: (rows: MediaDestination[]) => MediaDestination[]) {
  return db.transaction(() => {
    db.lockMeta(configuredKey, '[]');
    const previous = databaseMediaDestinations(db);
    const rows = update(previous);
    if (rows.length > 40) throw new UploadError(409, 'الحد الأقصى 40 وجهة مضافة من الإعدادات');
    db.setMeta(configuredKey, JSON.stringify(rows));
    const retained = new Set(rows.map(item => item.id));
    const removed = new Set(previous.filter(item => !retained.has(item.id)).map(item => item.id));
    if (removed.size) {
      db.lockMeta(watchKey, '[]');
      db.setMeta(watchKey, JSON.stringify(watches(db).filter(watch => !removed.has(watch.destinationId))));
    }
  });
}

export function replaceUploadDefault(rows: MediaDestination[], destination: MediaDestination) {
  return rows.map(row => {
    if (row.id === destination.id) return destination;
    if (destination.uploadDefault && row.uploadDefault === destination.uploadDefault &&
      row.stationId === destination.stationId && row.uploadDepartmentId === destination.uploadDepartmentId) {
      return { ...row, uploadDefault: undefined, uploadDepartmentId: undefined };
    }
    return row;
  });
}

export const destinationBinding = (d: MediaDestination) => createHash('sha256').update(JSON.stringify([d.remote, d.root, d.stationId, d.provider])).digest('hex');
export const destinationTarget = (d: MediaDestination, kind: 'read' | 'write') =>
  observedTarget(kind, 'destination:' + d.id, destinationBinding(d), kind === 'write' && d.uploadBase);
export const destinationRemotePath = (d: MediaDestination, relative: string) => d.remote + ':' + [d.root, relative].filter(Boolean).join('/');
export const destinationChild = (folder: string, name: string) => folder ? folder + '/' + name : name;

function entryName(value: unknown) {
  const name = destinationPath(value);
  if (!name || name.includes('/')) throw new UploadError(400, 'اسم العنصر غير صالح');
  return name;
}

function stationIdsForDestination(scope: Set<string>, auth: AuthContext, d: MediaDestination) {
  if (d.stationId !== ALL_STORAGE_STATIONS) return scope.has(d.stationId) ? [d.stationId] : [];
  const assignedStation = auth.user.stationId;
  const candidates = assignedStation ? (scope.has(assignedStation) ? [assignedStation] : []) : [...scope];
  return candidates.filter(id => storageDestinationServesStation(d, id));
}

function stationAccess(db: NewsroomDatabase, auth: AuthContext) {
  const settings = db.getRow('settings', 'singleton')?.d;
  return stationScope(stationsOf(settings), auth.user, stationGroupsOf(settings));
}

export function accessibleDestinations(db: NewsroomDatabase, auth: AuthContext) {
  if (!auth.can('media.view')) return [];
  const scope = stationAccess(db, auth);
  const chosenRole = findUserRole(auth.user, auth.roles)?.id;
  const baseRole = auth.roles.find(role => role.isSystemRole && role.roleCode === auth.user.role)?.id;
  return allMediaDestinations(db).filter(d => {
    if (d.excludedRoleIds?.some(id => id === chosenRole || id === baseRole)) return false;
    return stationIdsForDestination(scope, auth, d).some(id => auth.moduleAllowed('media', id));
  });
}

function writableDestinationStations(db: NewsroomDatabase, auth: AuthContext, d: MediaDestination) {
  return stationIdsForDestination(stationAccess(db, auth), auth, d).filter(id => auth.moduleAllowsNewWork('media', id));
}

export function destinationAllowsNewWork(db: NewsroomDatabase, auth: AuthContext, d: MediaDestination) {
  return writableDestinationStations(db, auth, d).length > 0;
}

export function resolveDestinationUploadStation(db: NewsroomDatabase, auth: AuthContext, d: MediaDestination) {
  const allowed = writableDestinationStations(db, auth, d);
  const main = stationsOf(db.getRow('settings', 'singleton')?.d).find(station => station.isMain)?.id;
  return main && allowed.includes(main) ? main : allowed[0];
}

export function requireDestination(db: NewsroomDatabase, auth: AuthContext, id: unknown, write = false) {
  const destination = accessibleDestinations(db, auth).find(value => value.id === id);
  if (!destination) throw new UploadError(404, 'وجهة التخزين غير متاحة لحسابك');
  if (write && (!destination.writable || !auth.can('media.upload') || !destinationAllowsNewWork(db, auth, destination))) {
    throw new UploadError(403, 'الوجهة متاحة للقراءة فقط');
  }
  return destination;
}

async function run(args: string[], transfer = false) {
  try {
    return (await exec('rclone', [...args, '--contimeout', '10s', '--timeout', '90s'], {
      windowsHide: true, timeout: transfer ? 60 * 60_000 : 45_000, maxBuffer: 8 * 1024 * 1024,
    })).stdout;
  } catch {
    throw new UploadError(502, 'تعذر تنفيذ العملية في وجهة التخزين. تحقق من الربط والصلاحيات والمجلد ثم أعد المحاولة.');
  }
}

export async function linkedMediaAccounts() {
  const output = await run(['listremotes', '--long']);
  return output.split(/\r?\n/).flatMap(line => {
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]{0,63}):\s+(drive|dropbox|smb|ftp)(?:\s|$)/.exec(line);
    if (!match) return [];
    const provider: MediaDestination['provider'] = match[2] === 'drive' ? 'gdrive' : match[2] as Exclude<StorageDestinationProvider, 'gdrive'>;
    return [{ remote: match[1], provider }];
  });
}

export async function listDestination(d: MediaDestination, folder: string, db?: NewsroomDatabase): Promise<DestinationEntry[]> {
  return observeStorage(db, destinationTarget(d, 'read'), () => listEntries(d, folder, db));
}

async function listEntries(d: MediaDestination, folder: string, db?: NewsroomDatabase): Promise<DestinationEntry[]> {
  const rows = d.remote.startsWith(nativeStoragePrefix) && db
    ? (await listNativeDestination(db, d, folder)).map(row => ({ Name: row.name, IsDir: row.folder, Size: row.size, ModTime: row.modifiedAt, readOnly: row.readOnly }))
    : JSON.parse(await run(['lsjson', destinationRemotePath(d, folder), '--no-mimetype'])) as Array<{
    Name: string; IsDir: boolean; Size: number; ModTime: string;
  }>;
  const entries = new Map<string, DestinationEntry>();
  for (const row of rows) {
    try {
      const name = entryName(row.Name);
      const existing = entries.get(name);
      if (existing) existing.ambiguous = true;
      else entries.set(name, { name, folder: row.IsDir, size: row.Size, modifiedAt: row.ModTime,
        ...('readOnly' in row && row.readOnly === true && { readOnly: true }) });
    } catch { /* An entry outside the supported path format cannot be addressed safely. */ }
  }
  return [...entries.values()].sort((a, b) => Number(b.folder) - Number(a.folder) || a.name.localeCompare(b.name, 'ar', { numeric: true }));
}

const destinationOperations = ['mkdir', 'rename-file', 'rename-folder', 'move-file', 'move-folder',
  'copy-file', 'copy-folder', 'delete-file', 'delete-folder', 'remove-empty-folder'] as const;
export type DestinationOperation = typeof destinationOperations[number];

export function isDestinationOperation(value: unknown): value is DestinationOperation {
  return typeof value === 'string' && destinationOperations.some(action => action === value);
}

export async function repairDriveDestinationRoot(d: MediaDestination, db: NewsroomDatabase) {
  if (d.provider !== 'gdrive' || !d.root) throw new UploadError(400, 'حدّد مسار مجلد داخل حساب Google Drive.');
  if (d.remote.startsWith(nativeStoragePrefix)) return repairNativeDriveRoot(db, d);
  await run(['mkdir', destinationRemotePath(d, '')]);
}

export async function prepareDestinationUploadFolder(d: MediaDestination, folder: string, db: NewsroomDatabase) {
  if (d.remote.startsWith(nativeStoragePrefix)) return prepareNativeDestinationFolder(db, d, folder);
  const root = JSON.parse(await run(['lsjson', destinationRemotePath(d, ''), '--stat', '--no-mimetype'])) as { IsDir?: boolean } | null;
  if (root?.IsDir !== true) throw new UploadError(404, 'مجلد وجهة التخزين غير متاح.');
  await run(['mkdir', destinationRemotePath(d, folder)]);
}

export async function changeDestination(d: MediaDestination, folder: string, operation: DestinationOperation,
  name: unknown, nextName: unknown, nextFolder: unknown, db?: NewsroomDatabase) {
  const entry = entryName(name);
  const native = db && d.remote.startsWith(nativeStoragePrefix) ? db : undefined;
  const lookup = (directory: string, item: string) => native
    ? findNativeDestinationEntry(native, d, directory, item)
    : listDestination(d, directory, db).then(rows => rows.find(row => row.name === item));
  const existing = await lookup(folder, entry);
  const sourcePath = destinationChild(folder, entry);
  const source = destinationRemotePath(d, sourcePath);
  const perform = (args: string[], targetFolder = folder, targetName = entry, transfer = false) => native
    ? changeNativeDestination(native, d, folder, entry, operation, targetFolder, targetName)
    : run(args, transfer);
  if (operation === 'mkdir') {
    if (existing) throw new UploadError(409, 'هذا الاسم موجود في المجلد');
    await perform(['mkdir', source]);
    return { sourcePath };
  }
  if (!existing) throw new UploadError(404, 'العنصر غير موجود في المجلد');
  if (existing.ambiguous) throw new UploadError(409, 'يوجد أكثر من عنصر بهذا الاسم. ميّز الأسماء في خدمة التخزين أولًا');
  const expectsFolder = operation.endsWith('-folder');
  if (existing.folder !== expectsFolder) throw new UploadError(400, expectsFolder ? 'اختر مجلدًا لتنفيذ الإجراء.' : 'اختر ملفًا لتنفيذ الإجراء.');
  if (operation === 'remove-empty-folder' || operation === 'delete-folder') {
    if (native && operation === 'remove-empty-folder') throw new UploadError(400, 'استخدم إجراء حذف المجلد في وجهة التخزين.');
    if (operation === 'delete-folder') throw new UploadError(400, 'يلزم فحص محتويات المجلد قبل الحذف.');
    await perform(['rmdir', source]);
    return { sourcePath };
  }
  if (operation === 'delete-file') {
    await perform(['deletefile', source]);
    return { sourcePath };
  }
  const action = operation.split('-')[0];
  const destination = action === 'rename' ? folder : destinationPath(nextFolder);
  const targetName = action === 'rename' || nextName !== undefined ? entryName(nextName) : entry;
  const targetPath = destinationChild(destination, targetName);
  if (targetPath === sourcePath || (existing.folder && destinationChild(destination, '').startsWith(sourcePath + '/'))) {
    throw new UploadError(400, 'اختر مجلدًا آخر أو اسمًا مختلفًا.');
  }
  if (await lookup(destination, targetName)) throw new UploadError(409, 'يوجد عنصر بالاسم نفسه في المجلد المقصود');
  const target = destinationRemotePath(d, targetPath);
  const args = action === 'copy'
    ? existing.folder ? ['copy', source, target, '--immutable', '--create-empty-src-dirs'] : ['copyto', source, target, '--immutable']
    : ['moveto', source, target, '--immutable'];
  await perform(args, destination, targetName, true);
  return { sourcePath, targetPath };
}

export async function uploadToDestination(d: MediaDestination, folder: string, local: string, name: string, db?: NewsroomDatabase) {
  return observeStorage(db, destinationTarget(d, 'write'), () => uploadFile(d, folder, local, name, db));
}

async function uploadFile(d: MediaDestination, folder: string, local: string, name: string, db?: NewsroomDatabase) {
  const file = safeFileName(name);
  if (db && d.remote.startsWith(nativeStoragePrefix)) return uploadNativeDestination(db, d, folder, local, file);
  const { size } = await fs.stat(local);
  await run(['copyto', local, destinationRemotePath(d, destinationChild(folder, file)), '--immutable', '--checksum'], true);
  // Rclone can fall back to size when the remote has no common hash, for example SMB.
  const entry = { name: file, size, folder: false, modifiedAt: '' };
  const [localHash, remoteHash] = await Promise.all([
    sha256Of(createReadStream(local)), sha256Of(streamDestination(d, folder, entry, db)),
  ]).catch(() => { throw new UploadError(502, 'تعذّر التحقق من الملف في وجهة التخزين'); });
  if (localHash !== remoteHash) throw new UploadError(502, 'محتوى الملف المحفوظ في وجهة التخزين غير مطابق');
  return file;
}

export async function destinationFile(d: MediaDestination, folder: string, name: unknown, db?: NewsroomDatabase) {
  const file = entryName(name);
  const entry = db && d.remote.startsWith(nativeStoragePrefix)
    ? await findNativeDestinationEntry(db, d, folder, file)
    : (await listDestination(d, folder, db)).find(row => !row.folder && row.name === file);
  if (!entry || entry.folder) throw new UploadError(404, 'الملف غير موجود');
  if (entry.ambiguous) throw new UploadError(409, 'يوجد أكثر من عنصر بهذا الاسم. ميّز الأسماء في خدمة التخزين أولًا');
  return entry;
}

export function streamDestination(d: MediaDestination, folder: string, entry: DestinationEntry, db?: NewsroomDatabase) {
  async function *read() {
    if (db && d.remote.startsWith(nativeStoragePrefix)) {
      const response = await readNativeDestination(db, d, folder, entry.name);
      if (!response.body) throw new UploadError(502, 'رد التخزين لا يحتوي على ملف');
      let size = 0;
      for await (const chunk of Readable.fromWeb(response.body as Parameters<typeof Readable.fromWeb>[0])) {
        size += chunk.length;
        if (size > entry.size) throw new UploadError(502, 'تغيّر حجم الملف أثناء القراءة');
        yield chunk;
      }
      if (size !== entry.size) throw new UploadError(502, 'انقطع تنزيل الملف');
      return;
    }
    const process = spawn('rclone', ['cat', destinationRemotePath(d, destinationChild(folder, entry.name)),
      '--contimeout', '10s', '--timeout', '90s'], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let failure = false;
    const exited = new Promise<void>(resolve => {
      process.once('error', () => { failure = true; resolve(); });
      process.once('close', code => { failure = code !== 0; resolve(); });
    });
    let size = 0;
    try {
      for await (const chunk of process.stdout) {
        size += chunk.length;
        if (size > entry.size) throw new Error('Unexpected file length');
        yield chunk;
      }
      await exited;
      if (failure || size !== entry.size) throw new Error('Storage transfer failed');
    } finally { if (process.exitCode === null) process.kill(); }
  }
  return Readable.from(read(), { objectMode: false });
}

export async function downloadDestination(d: MediaDestination, folder: string, name: unknown, res: Response, db?: NewsroomDatabase) {
  const entry = await destinationFile(d, folder, name, db);
  res.attachment(entry.name).type('application/octet-stream').set('Content-Length', String(entry.size));
  await pipeline(streamDestination(d, folder, entry, db), res);
}

function watches(db: NewsroomDatabase): Watch[] { return JSON.parse(db.getMeta(watchKey) || '[]'); }
export function watchedFolders(db: NewsroomDatabase, userId: string, destinationId: string) {
  return watches(db).filter(w => w.userId === userId && w.destinationId === destinationId).map(w => ({ path: w.path, recipient: w.recipient, kind: w.kind, keywords: w.keywords, includeUpdates: w.includeUpdates, catalog: w.catalog }));
}

export async function updateDestinationWatch(db: NewsroomDatabase, d: MediaDestination, userId: string, path: string, enabled: boolean, recipient?: DestinationRecipient, kind?: DestinationKind, keywords?: string[], includeUpdates = false, catalog = false) {
  const files = enabled ? (await listDestination(d, path, db)).filter(e => !e.folder) : [];
  const seen = files.map(e => e.name);
  const versions = includeUpdates ? Object.fromEntries(files.map(file => [file.name, storageFileVersion(file)])) : undefined;
  db.transaction(() => {
    db.lockMeta(watchKey, '[]');
    const current = watches(db).filter(w => !(w.userId === userId && w.destinationId === d.id && w.path === path));
    if (enabled) {
      if (current.length >= 60 || current.filter(w => w.userId === userId).length >= 10) throw new UploadError(409, 'بلغت الحد المسموح لمتابعة المجلدات');
      current.push({ catalog, userId, recipient, kind, keywords, includeUpdates, versions, destinationId: d.id, path, binding: destinationBinding(d), seen });
    }
    db.setMeta(watchKey, JSON.stringify(current));
  });
}

const storageFileVersion = (file: DestinationEntry) => JSON.stringify([file.modifiedAt, file.size]);

export async function pollMediaDestinations(db: NewsroomDatabase) {
  const snapshots = watches(db);
  const cache = new Map<string, Promise<DestinationEntry[]>>();
  for (const watch of snapshots) {
    const user = db.getRow('users', watch.userId)?.d;
    if (!user || user.isActive === false || user.deletedAt) continue;
    const auth = buildAuthContext(db, user, 'storage-watch');
    const d = accessibleDestinations(db, auth).find(item => item.id === watch.destinationId && destinationBinding(item) === watch.binding);
    if (!d) continue;
    const key = JSON.stringify([d.id, watch.path]);
    if (!cache.has(key)) cache.set(key, listDestination(d, watch.path, db));
    const result = await cache.get(key)?.catch(() => null);
    if (!result) continue;
    const files = result.filter(e => !e.folder);
    const seen = files.map(e => e.name);
    const versions = watch.includeUpdates ? Object.fromEntries(files.map(file => [file.name, storageFileVersion(file)])) : undefined;
    if (JSON.stringify(seen) === JSON.stringify(watch.seen) && JSON.stringify(versions) === JSON.stringify(watch.versions)) continue;
    db.transaction(() => {
      db.lockMeta(watchKey, '[]');
      const current = watches(db);
      const same = current.find(w => w.userId === watch.userId && w.destinationId === d.id && w.path === watch.path);
      if (!same || same.binding !== destinationBinding(d) || JSON.stringify(same) !== JSON.stringify(watch)) return;
      const previous = new Set(same.seen);
      const added = files.filter(file => {
        const oldVersion = same.versions && Object.hasOwn(same.versions, file.name) ? same.versions[file.name] : undefined;
        return (!previous.has(file.name) || (same.includeUpdates && oldVersion && oldVersion !== storageFileVersion(file))) &&
          (!same.kind || extensions[same.kind].has(file.name.split('.').pop()!.toLowerCase())) &&
          (!same.keywords?.length || watchWordHits(file.name, same.keywords).length);
      });
      if (added.length) {
        const catalogEnabled = same.catalog && auth.can('system.settings') && auth.can('media.upload') && destinationAllowsNewWork(db, auth, d);
        const managedNames = catalogEnabled ? managedNamesInFolder(db, d, watch.path) : undefined;
        for (const file of added) {
          const details = destinationChild(watch.path, file.name);
          if (managedNames && !managedNames.has(file.name) && !previous.has(file.name) && !file.ambiguous) {
            const ext = file.name.split('.').pop()?.toLowerCase();
            const mimeType = ext === 'jpeg' ? 'image/jpeg' : Object.entries(ALLOWED_UPLOAD_TYPES).find(([, value]) => value === ext)?.[0];
            const uploadId = 'upl-watch-' + createHash('sha256').update(JSON.stringify([d.id, same.binding, details])).digest('hex').slice(0, 32);
            if (mimeType && !db.getUpload(uploadId)) {
              const createdAt = new Date().toISOString();
              registerManagedDestination(db, { id: uploadId, storedName: uploadId + '.' + ext, originalName: file.name,
                sizeBytes: file.size, mimeType, uploadedBy: user.id, createdAt, scope: 'media' },
                { id: d.id, folder: watch.path, binding: same.binding, name: file.name },
                { ...user, stationId: d.stationId === ALL_STORAGE_STATIONS ? user.stationId : d.stationId }, true);
            }
          }
          const hash = createHash('sha256').update(JSON.stringify([d.id, same.binding, details, file.modifiedAt, file.size])).digest('hex');
          const id = 'aud-storage-' + hash;
          if (!db.getRow('auditLogs', id, true)) {
            db.writeRow('auditLogs', id, { id, userId: 'system', userName: 'متابعة المجلدات', userRole: 'SUPER_ADMIN',
              actionType: 'STORAGE_FILE_DISCOVERED', targetEntity: destinationAuditEntity, targetId: d.id, severity: 'INFO',
              details, ipAddress: 'unknown', timestamp: new Date().toISOString() }, db.positionBounds('auditLogs').min - 1, null);
          }
        }
        const targets = !same.recipient ? [user] : auth.can('system.settings') ? db.listCollection('users').map(row => row.d).filter(candidate =>
          candidate && (same.recipient?.type === 'user' ? same.recipient.id === candidate.id : same.recipient?.id === candidate.departmentId)) : [];
        for (const candidate of targets) {
          if (candidate.isActive === false || candidate.deletedAt ||
              !accessibleDestinations(db, buildAuthContext(db, candidate, 'storage-watch')).some(item => item.id === d.id)) continue;
          writeNotification(db, { userId: candidate.id, title: (same.includeUpdates ? 'ملفات جديدة أو محدّثة في ' : 'مواد جديدة في ') + d.label,
            message: (watch.path || 'المجلد الرئيسي') + ' — ' + added.length + ' ملف: ' + added.slice(0, 3).map(file => file.name).join('، '),
            category: 'system', linkUrl: '/media/storage/' + d.id + (watch.path ? '/' + encodeURIComponent(watch.path) : '') });
        }
      }
      same.seen = seen;
      same.versions = versions;
      db.setMeta(watchKey, JSON.stringify(current));
    });
  }
}
