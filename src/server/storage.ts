import { isNasBackupPath } from './primaryBackupStorage';
import { cloudTarget, observeStorage } from './integrationHealth';
import { requireModule } from './moduleAccess';
import { libraryFolders, readLibraryFolder, resolveLibraryFile } from './libraryFolders';
import { destinationAuditEntity, streamDestination } from './mediaDestinations';
import { downloadableMediaUpload, downloadableMediaUploads } from './linkedMedia';
import { accessManagedMedia, managedMediaPlace, managedMediaReference, managedMediaThumbnail } from './managedMediaDestination';
import { thumbnailFromFile, thumbnailFromResponse, thumbnailInputLimit } from './mediaThumbnail';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import { stationsOf } from '../shared/stations';
import { stationWall } from '../shared/stationTime';
import { stationTimeZone } from '../shared/dates';
import { PassThrough, Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { Express, NextFunction, Request, Response } from 'express';
import type { AppConfig } from './config';
import type { NewsroomDatabase, UploadRecord } from './db';
import { logger } from './logger';
import { requirePermission } from './auth';
import { sha256Of } from './uploadIntegrity';
import { ALLOWED_UPLOAD_TYPES, MEDIA_FILE_URL_PREFIX, mediaUploadIsTrashed, type StagedUploadPersistence, UploadError, uploadsDir, validateUploadSignature } from './uploads';
import { DropboxClient, DropboxError, authorizeUrl as dropboxAuthorizeUrl, dropboxFileHash, dropboxMissingScope, dropboxPath, exchangeAuthorizationCode, type DropboxCredentials } from './dropbox';
import { validDropboxAppKey, validDropboxTeamMemberId } from '../shared/dropboxAuthorization';
import { dropboxTeamDirectory } from './dropboxTeamDirectory';
import { DriveClient, DriveError, driveAuthorizeUrl, exchangeDriveCode, parseDriveServiceAccount, type DriveCredentials, type DriveRefreshCredentials } from './gdrive';
import { newId } from '../shared/ids';
import {
  CLOUD_NAMES,
  addressInRanges,
  datedFolder,
  safeFileName,
  storageOf,
  type CloudProviderId,
  type CopyTarget,
  type DropboxCheckStatus,
  type DropboxVerification,
  type StorageCopy,
  type StorageLocations,
  type MediaStoragePlace,
  type StorageStatus,
} from '../shared/storage';

/**
 * Keeping uploaded material in Dropbox, Google Drive and the station's shared folder.
 *
 * Uploads are committed to the configured primary destination before returning success. A background
 * job makes any additional copies. The shared folder is written either by the server itself (SHARE_DIRECTORY: the share is
 * mounted on the server) or by «جسر مدار» (bridge/madar-bridge.mjs) on a computer inside the
 * network, which also reports the folder's files so the library can search them.
 */

export function cloudUploadDayFolder(db: NewsroomDatabase, root: string, stationId?: string, at: Date | number = Date.now()) {
  const zone = stationTimeZone(db.getRow('settings', 'singleton')?.d.defaultTimezone) || 'UTC';
  const datePath = stationWall(at, zone).date.split('-').join('/');
  const station = stationsOf(db.getRow('settings', 'singleton')?.d).find(item => stationId ? item.id === stationId : item.isMain);
  const segment = safeFileName(station?.id || stationId || 'main');
  const last = root.split('/').filter(Boolean).at(-1)?.toLowerCase();
  return last === segment.toLowerCase() || (last && last === station?.name.toLowerCase()) ? datePath : segment + '/' + datePath;
}

export const BRIDGE_VERSION = '1.2.0';
const BRIDGE_ONLINE_MS = 90_000;
const EXT_TO_MIME = Object.fromEntries(Object.entries(ALLOWED_UPLOAD_TYPES).map(([mime, ext]) => [ext, mime]));
/** Extensions not in the upload list that are still useful to bring in from a share/cloud. */
const EXTRA_TYPES: Record<string, string> = { jpeg: 'image/jpeg', mxf: 'application/mxf', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' };

export function mimeForName(name: string): string | null {
  const ext = path.extname(name).slice(1).toLowerCase();
  return EXT_TO_MIME[ext] || EXTRA_TYPES[ext] || null;
}

interface Deps {
  db: NewsroomDatabase;
  config: AppConfig;
  HttpError: new (status: number, message: string, code?: string) => Error;
  wrap: (fn: (req: any, res: Response, next: NextFunction) => Promise<unknown>) => any;
  audit: (actor: any, actionType: string, targetEntity: string, targetId: string, severity: string, details: string, ip?: string) => void;
}

interface StoredCreds<T> {
  creds: T;
  account?: string;
  connectedAt?: string;
}

const lastErrors: Partial<Record<CopyTarget, string>> = {};

// ---------------------------------------------------------------------------
// Credentials (server only: never in the synced settings)
// ---------------------------------------------------------------------------

function readMetaJson<T>(db: NewsroomDatabase, key: string): T | null {
  const raw = db.getMeta(key);
  if (!raw) return null;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return null;
  }
}

export function dropboxCredentials(db: NewsroomDatabase, env = process.env): StoredCreds<DropboxCredentials> & { fromEnv: boolean } | null {
  if (env.DROPBOX_APP_KEY && env.DROPBOX_APP_SECRET && env.DROPBOX_REFRESH_TOKEN) {
    return {
      creds: {
        appKey: env.DROPBOX_APP_KEY,
        appSecret: env.DROPBOX_APP_SECRET,
        refreshToken: env.DROPBOX_REFRESH_TOKEN,
        teamMemberId: env.DROPBOX_TEAM_MEMBER_ID?.trim() || undefined,
        teamRootNamespaceId: env.DROPBOX_TEAM_NAMESPACE_ID?.trim() || undefined,
      },
      fromEnv: true,
    };
  }
  const stored = readMetaJson<StoredCreds<DropboxCredentials>>(db, 'storage.dropbox.credentials');
  return stored?.creds?.refreshToken ? { ...stored, fromEnv: false } : null;
}

function driveManagedByEnvironment(env = process.env): boolean {
  return !!env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim() || !!(env.GDRIVE_CLIENT_ID && env.GDRIVE_CLIENT_SECRET && env.GDRIVE_REFRESH_TOKEN);
}

export function driveCredentials(db: NewsroomDatabase, env = process.env): StoredCreds<DriveCredentials> & { fromEnv: boolean } | null {
  const serviceJson = env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim();
  if (serviceJson) {
    const creds = parseDriveServiceAccount(serviceJson);
    return creds ? { creds, account: creds.clientEmail, fromEnv: true } : null;
  }
  return legacyDriveCredentials(db, env);
}

function legacyDriveCredentials(db: NewsroomDatabase, env = process.env): StoredCreds<DriveRefreshCredentials> & { fromEnv: boolean } | null {
  if (env.GDRIVE_CLIENT_ID && env.GDRIVE_CLIENT_SECRET && env.GDRIVE_REFRESH_TOKEN) {
    return { creds: { clientId: env.GDRIVE_CLIENT_ID, clientSecret: env.GDRIVE_CLIENT_SECRET, refreshToken: env.GDRIVE_REFRESH_TOKEN }, fromEnv: true };
  }
  const stored = readMetaJson<StoredCreds<DriveRefreshCredentials>>(db, 'storage.gdrive.credentials');
  return stored?.creds?.refreshToken ? { ...stored, fromEnv: false } : null;
}

const clients: { dropbox?: { key: string; client: DropboxClient }; gdrive?: { key: string; client: DriveClient }; legacyDrive?: { key: string; client: DriveClient } } = {};

function dropboxClient(db: NewsroomDatabase): DropboxClient | null {
  const c = dropboxCredentials(db);
  if (!c) return null;
  const key = hashToken(JSON.stringify(c.creds));
  if (clients.dropbox?.key !== key) clients.dropbox = { key, client: new DropboxClient(c.creds) };
  return clients.dropbox.client;
}

async function dropboxCheck(
  probe: () => Promise<unknown>,
  kind: 'credentials' | 'folder' | 'scope',
): Promise<DropboxCheckStatus> {
  try {
    await probe();
    return 'verified';
  } catch (err) {
    if (!(err instanceof DropboxError)) return 'unavailable';
    if (err.status === 429 || err.status >= 500) return 'unavailable';
    const detail = err.summary || '';
    if (dropboxMissingScope(err)) return 'missing_scope';
    if (detail === 'invalid_team_member') return 'invalid_team_member';
    if (detail === 'invalid_root') return 'root_changed';
    if (kind === 'folder') {
      if (err.status === 404 || /^path\/(not_found|not_folder)(\/|$)/.test(detail)) return 'folder_missing';
      if (err.status === 403 || /^path\/no_permission(\/|$)/.test(detail)) return 'folder_denied';
    }
    if (err.status === 401 || /^(invalid_client|invalid_grant)$/.test(detail)) return 'invalid_credentials';
    return 'failed';
  }
}

function driveClient(db: NewsroomDatabase, legacy = false): DriveClient | null {
  const credentials = legacy ? legacyDriveCredentials(db) : driveCredentials(db);
  if (!credentials) return null;
  const key = hashToken(JSON.stringify(credentials.creds));
  const cache = legacy ? 'legacyDrive' : 'gdrive';
  if (clients[cache]?.key !== key) clients[cache] = { key, client: new DriveClient(credentials.creds) };
  return clients[cache].client;
}

// Read a bounded sample in memory. Never return content, provider paths or credentials in the rehearsal report.
export async function checkBackupRead(bytes: number, read: (range: string) => Promise<globalThis.Response>) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0) return 'unverified' as const;
  const size = Math.min(bytes, 65536);
  const response = await read('bytes=0-' + (size - 1));
  const stream = response.body?.getReader();
  if (!stream) return 'unverified' as const;
  try {
    if (response.status === 206) {
      if (response.headers.get('content-range') !== `bytes 0-${size - 1}/${bytes}`) return 'mismatch' as const;
    } else if (response.status !== 200 || size !== bytes) return 'unverified' as const;
    let total = 0;
    while (total <= size) {
      const chunk = await stream.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
    }
    return total === size ? 'available' as const : 'mismatch' as const;
  } finally {
    await stream.cancel().catch(() => {});
  }
}

/** Only inspect managed copies. Snapshot paths never select a provider or URL. */
export async function checkBackupCloudCopy(db: NewsroomDatabase, copy: {
  uploadId: string; target: 'dropbox' | 'gdrive'; path: string; bytes: number;
}, signal: AbortSignal): Promise<'available' | 'missing' | 'mismatch' | 'unverified'> {
  if (!db.copiesOf(copy.uploadId).some(item => item.target === copy.target && item.state === 'DONE' && item.remotePath === copy.path)) {
    return 'unverified';
  }
  try {
    if (copy.target === 'dropbox') {
      const client = dropboxClient(db);
      if (!client) return 'unverified';
      const entry = await client.metadata(copy.path, signal);
      if (entry.isFolder || entry.path.toLowerCase() !== copy.path.toLowerCase() || entry.size !== copy.bytes) return 'mismatch';
      return await checkBackupRead(copy.bytes, range => client.download(copy.path, range, signal));
    }
    const client = driveClient(db);
    if (!client) return 'unverified';
    const entry = await client.get(copy.path, signal);
    if (entry.trashed) return 'missing';
    if (entry.isFolder || entry.id !== copy.path || entry.size !== copy.bytes) return 'mismatch';
    return await checkBackupRead(copy.bytes, range => client.download(copy.path, range, signal));
  } catch (error) {
    if (error instanceof DropboxError && [404, 409].includes(error.status) && /^path\/not_found(\/|$)/.test(error.summary ?? '')) return 'missing';
    // A Drive 404 can also mean the account has no access to the file.
    return 'unverified';
  }
}

/** Keep existing OAuth-backed media playable during a service-account cutover. */
async function downloadDriveCopy(db: NewsroomDatabase, id: string, range?: string) {
  const client = driveClient(db);
  if (!process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim()) return client?.download(id, range);
  if (client) {
    try {
      return await client.download(id, range);
    } catch (error) {
      if (!(error instanceof DriveError) || ![401, 403, 404].includes(error.status)) throw error;
      const legacy = driveClient(db, true);
      if (!legacy) throw error;
      return legacy.download(id, range);
    }
  }
  return driveClient(db, true)?.download(id, range);
}

function settingsOf(db: NewsroomDatabase) {
  return storageOf(db.getRow('settings', 'singleton')?.d);
}

/** Connected and switched on in the settings. */
export function activeClouds(db: NewsroomDatabase): CloudProviderId[] {
  const s = settingsOf(db);
  const out: CloudProviderId[] = [];
  if (s.dropbox.enabled && dropboxCredentials(db)) out.push('dropbox');
  if (s.gdrive.enabled && driveCredentials(db)) out.push('gdrive');
  return out;
}

export function shareMode(db: NewsroomDatabase): 'direct' | 'bridge' | 'none' {
  if (process.env.SHARE_DIRECTORY) return 'direct';
  if (db.getMeta('storage.bridge.tokenHash')) return 'bridge';
  return 'none';
}

function bridgeHeartbeat(db: NewsroomDatabase): { at: string; version?: string; writeProbe?: { ok: boolean; at: string } } | null {
  return readMetaJson(db, 'storage.bridge.heartbeat');
}

function bridgeOnline(db: NewsroomDatabase): boolean {
  const hb = bridgeHeartbeat(db);
  return !!hb && Date.now() - Date.parse(hb.at) < BRIDGE_ONLINE_MS;
}

export function isLocalRequest(db: NewsroomDatabase, req: Request): boolean {
  return addressInRanges(req.ip, settingsOf(db).share.localNetworks);
}

/** Copies to queue for a file a colleague just uploaded to the library. */
function inDropboxFolder(value: string, root: string) {
  const path = dropboxPath(value).toLowerCase();
  const base = dropboxPath(root).toLowerCase();
  return path === base || path.startsWith(base + '/');
}

export function queueCopiesForUpload(db: NewsroomDatabase, record: UploadRecord, req?: Request) {
  const requested = req?.get('x-storage-cloud-targets');
  const selected = requested === undefined ? undefined : new Set(requested.split(','));
  const completed = new Set(db.copiesOf(record.id).filter((copy) => copy.state === 'DONE').map((copy) => copy.target));
  for (const cloud of activeClouds(db)) {
    if (!completed.has(cloud) && (!selected || selected.has(cloud))) db.queueCopy(record.id, cloud);
  }
  const share = settingsOf(db).share;
  if (req && !completed.has('share') && share.enabled && shareMode(db) !== 'none' && req.get('x-storage-share') === '1' && isLocalRequest(db, req)) db.queueCopy(record.id, 'share');
}

// ---------------------------------------------------------------------------
// Copying (background job)
// ---------------------------------------------------------------------------

function localPathOf(config: Pick<AppConfig, 'dataDir'>, record: UploadRecord): string | null {
  if (record.localEvicted || !record.storedName) return null;
  const p = path.join(uploadsDir(config.dataDir), record.storedName);
  return fs.existsSync(p) ? p : null;
}

function withinDirectory(root: string, candidate: string) {
  const relative = path.relative(root, candidate);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export async function mountedShareRoot() {
  const configured = process.env.SHARE_DIRECTORY;
  if (!configured) throw new Error('المجلد المشترك غير مركّب على الخادم');
  const root = await fs.promises.realpath(configured);
  if (!(await fs.promises.stat(root)).isDirectory()) throw new Error('مسار المجلد المشترك غير صالح');
  return root;
}

async function serviceDriveRoot(db: NewsroomDatabase, client: DriveClient, id = settingsOf(db).gdrive.rootFolderId) {
  if (!id) throw new DriveError(422, 'أدخل معرّف مجلد مساحة Google Drive المشتركة');
  return client.sharedFolder(id);
}

async function driveRootId(db: NewsroomDatabase, client: DriveClient): Promise<string> {
  const s = settingsOf(db).gdrive;
  if (process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim()) {
    const root = await serviceDriveRoot(db, client);
    if (!root.canAddChildren) throw new DriveError(403, 'حساب الخدمة لا يستطيع رفع الملفات إلى المجلد المشترك');
    return root.id;
  }
  if (s.rootFolderId) return s.rootFolderId;
  const key = `storage.gdrive.rootId:${s.rootName}`;
  const known = db.getMeta(key);
  if (known) return known;
  const id = await client.folder(s.rootName, 'root');
  db.setMeta(key, id);
  return id;
}

/** Unique name inside a folder of the shared directory. */
function uniqueTarget(dir: string, name: string): string {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let candidate = path.join(dir, name);
  for (let i = 2; fs.existsSync(candidate); i++) candidate = path.join(dir, `${base} (${i})${ext}`);
  return candidate;
}

async function copyBytes(db: NewsroomDatabase, target: CopyTarget, record: UploadRecord, source: string, primaryDataDir?: string): Promise<string> {
  return observeStorage(db, cloudTarget(db, target), () => transferBytes(db, target, record, source, primaryDataDir));
}

async function transferBytes(db: NewsroomDatabase, target: CopyTarget, record: UploadRecord, source: string, primaryDataDir?: string): Promise<string> {
  const primary = primaryDataDir !== undefined;
  const name = safeFileName(primary ? `${record.id}-${record.originalName}` : record.originalName);
  const folder = datedFolder(new Date(record.createdAt));
  if (target === 'dropbox') {
    const client = dropboxClient(db);
    if (!client) throw new Error('Dropbox غير مربوط');
    const stationId = db.getRow('users', record.uploadedBy)?.d.stationId;
    const root = settingsOf(db).dropbox.rootPath;
    const directory = dropboxPath(root, cloudUploadDayFolder(db, root, stationId, new Date(record.createdAt)));
    if (primary) {
      // Independent library records keep independent permissions. Reuse only a verified,
      // immutable cloud object for this uploader, station, day, name and content.
      const digest = await dropboxFileHash(source);
      const key = crypto.createHash('sha256').update(JSON.stringify([
        db.dbId, stationId, record.uploadedBy, record.originalName.normalize('NFC'), record.mimeType, digest,
      ])).digest('hex').slice(0, 32);
      const targetPath = dropboxPath(directory, safeFileName(`upl-${key}-${record.originalName}`));
      const verify = () => client.matchingFile(targetPath, record.sizeBytes, digest);
      const existing = await verify();
      if (existing) return existing.path;
      try {
        return (await client.upload(source, targetPath, record.sizeBytes, false)).path;
      } catch (error) {
        // Two concurrent requests can both see the path as missing. Never rename or overwrite.
        if (error instanceof DropboxError && error.status === 409 && /(^|\/)conflict\/file(\/|$)/.test(error.summary ?? '')) {
          const winner = await verify();
          if (winner) return winner.path;
        }
        throw error;
      }
    }
    const entry = await client.upload(source, dropboxPath(directory, name), record.sizeBytes);
    return entry.path;
  }
  if (target === 'gdrive') {
    const client = driveClient(db);
    if (!client) throw new Error('Google Drive غير مربوط');
    const parent = await client.folderPath(await driveRootId(db, client), folder.split('/'));
    const entry = await client.upload(source, parent, name, record.sizeBytes, record.mimeType);
    return entry.id;
  }

  if (target !== 'share') throw new Error('وجهة تخزين الوسائط غير صالحة');
  const root = await mountedShareRoot();
  const dataRoot = primaryDataDir === undefined ? null : await fs.promises.realpath(primaryDataDir);
  const ensureOutsideData = (destination: string) => {
    if (dataRoot && (!path.relative(dataRoot, destination) || withinDirectory(dataRoot, destination))) {
      throw new Error('يجب أن يكون المجلد المشترك الأساسي خارج مجلد بيانات الخادم');
    }
  };
  ensureOutsideData(root);
  let dir = root;
  for (const segment of folder.split('/')) {
    const next = path.join(dir, segment);
    await fs.promises.mkdir(next).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') throw error;
    });
    dir = await fs.promises.realpath(next);
    if (!withinDirectory(root, dir)) throw new Error('مسار الحفظ خارج المجلد المشترك');
    ensureOutsideData(dir);
  }
  const destination = primary ? path.join(dir, name) : uniqueTarget(dir, name);
  const temporary = primary ? path.join(dir, `.${newId('madar-media')}.part`) : destination;
  let copied = false;
  try {
    await fs.promises.copyFile(source, temporary, fs.constants.COPYFILE_EXCL);
    copied = true;
    const handle = await fs.promises.open(temporary, 'r+');
    try {
      await handle.sync();
      if (record.sizeBytes > 0 && (await handle.stat()).size !== record.sizeBytes) throw new Error('حجم الملف المنسوخ غير مطابق');
    } finally { await handle.close(); }
    const [localHash, remoteHash] = await Promise.all([
      sha256Of(fs.createReadStream(source)), sha256Of(fs.createReadStream(temporary)),
    ]);
    if (localHash !== remoteHash) throw new Error('محتوى الملف المنسوخ غير مطابق');
    if (primary) await fs.promises.rename(temporary, destination);
  } catch (error) {
    if (copied) await fs.promises.rm(temporary, { force: true }).catch(() => undefined);
    throw error;
  }
  return path.relative(root, destination).split(path.sep).join('/');
}

const MEDIA_STAGING_TTL_MS = 24 * 60 * 60 * 1000;
const mediaStagingDirectory = (dataDir: string) => path.join(dataDir, 'media-storage-staging');

async function cleanMediaStaging(dataDir: string) {
  const dir = mediaStagingDirectory(dataDir);
  const entries = await fs.promises.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (!entry.isFile() || !/^(?:upl|copy)-[A-Za-z0-9_.-]+\.part$/.test(entry.name)) continue;
    const file = path.join(dir, entry.name);
    const stat = await fs.promises.stat(file).catch(() => null);
    if (stat && Date.now() - stat.mtimeMs > MEDIA_STAGING_TTL_MS) await fs.promises.rm(file, { force: true }).catch(() => undefined);
  }
}

export function mediaUploadPersistence(db: NewsroomDatabase, config: Pick<AppConfig, 'dataDir'>): StagedUploadPersistence | undefined {
  const primary = settingsOf(db).primaryMedia;
  if (primary === 'local') return undefined;
  const target = primary === 'nas' ? 'share' : primary;
  return {
    stagingDirectory: mediaStagingDirectory(config.dataDir),
    async commit(record, sourcePath) {
      try {
        const remotePath = await copyBytes(db, target, record, sourcePath, config.dataDir);
        if (!remotePath) throw new Error('لم تؤكد وجهة التخزين مسار الملف');
        const stored = { ...record, localEvicted: true, remotePrimary: true };
        db.transaction(() => {
          db.insertUpload(stored);
          db.queueCopy(stored.id, target, 'DONE', remotePath);
        });
        return stored;
      } catch (err) {
        logger.warn('primary media upload failed', { id: record.id, target, error: String(err) });
        throw new UploadError(503, 'تعذر حفظ الملف في وجهة تخزين الوسائط الأساسية. أعد المحاولة بعد التحقق من اتصال الوجهة.');
      }
    },
  };
}

async function copyOne(db: NewsroomDatabase, config: AppConfig, target: CopyTarget, uploadId: string) {
  const record = db.getUpload(uploadId);
  if (!record) return db.deleteCopies(uploadId);
  const source = await openStoredUpload(db, config, record);
  if (!source) throw new Error('لا توجد نسخة متاحة من الملف');
  let remotePath: string;
  if (source.kind === 'file') {
    remotePath = await copyBytes(db, target, record, source.path);
  } else {
    if (!source.response.body) throw new Error('وجهة التخزين لم ترسل محتوى الملف');
    const dir = mediaStagingDirectory(config.dataDir);
    await fs.promises.mkdir(dir, { recursive: true });
    const stage = path.join(dir, `${newId('copy')}.part`);
    try {
      await pipeline(Readable.fromWeb(source.response.body as any), fs.createWriteStream(stage, { flags: 'wx' }));
      if (record.sizeBytes > 0 && (await fs.promises.stat(stage)).size !== record.sizeBytes) throw new Error('حجم الملف المنسوخ غير مطابق');
      remotePath = await copyBytes(db, target, record, stage);
    } finally {
      await fs.promises.rm(stage, { force: true }).catch((err) => {
        logger.warn('could not clean storage copy staging file', { id: record.id, error: String(err) });
      });
    }
  }
  db.finishCopy(uploadId, target, remotePath);
  maybeEvict(db, config, uploadId);
}

/** Frees the server's disk once a cloud holds the file, when the settings ask for it. */
function maybeEvict(db: NewsroomDatabase, config: AppConfig, uploadId: string) {
  if (settingsOf(db).keepLocalCopy || mediaUploadIsTrashed(db, uploadId)) return;
  const copies = db.copiesOf(uploadId);
  if (!copies.length || copies.some((c) => c.state !== 'DONE')) return;
  if (!copies.some((c) => c.target === 'dropbox' || c.target === 'gdrive')) return;
  const record = db.getUpload(uploadId);
  const local = record && localPathOf(config, record);
  if (!local) return;
  fs.rm(local, { force: true }, (err) => {
    if (err) logger.warn('could not free a copied upload', { id: uploadId, error: String(err) });
    else db.setUploadEvicted(uploadId, true);
  });
}

let syncing = false;

/** One pass of the copy queue; returns how many copies finished. */
export async function runStorageSync(db: NewsroomDatabase, config: AppConfig): Promise<number> {
  if (syncing) return 0;
  syncing = true;
  let done = 0;
  try {
    await cleanMediaStaging(config.dataDir);
    const targets: CopyTarget[] = [...activeClouds(db)];
    if (shareMode(db) === 'direct' && settingsOf(db).share.enabled) targets.push('share');
    for (const target of targets) {
      for (const copy of db.dueCopies(target, 3)) {
        try {
          await copyOne(db, config, target, copy.uploadId);
          delete lastErrors[target];
          done++;
        } catch (err) {
          const message = err instanceof DropboxError || err instanceof DriveError ? err.message : String((err as Error)?.message || err);
          lastErrors[target] = message;
          db.failCopy(copy.uploadId, target, message);
          logger.warn('storage copy failed', { target, upload: copy.uploadId, error: String((err as any)?.detail || (err as any)?.summary || message) });
          // A provider that is down fails every file the same way: try again next pass.
          if (err instanceof DropboxError || err instanceof DriveError) break;
        }
      }
    }
  } finally {
    syncing = false;
  }
  return done;
}

// ---------------------------------------------------------------------------
// Reading a file wherever it is
// ---------------------------------------------------------------------------

async function pipeRemote(upstream: globalThis.Response, res: Response, record: UploadRecord, observeBytes?: (count: number) => void) {
  res.status(upstream.status === 206 ? 206 : 200);
  for (const h of ['content-length', 'content-range', 'accept-ranges']) {
    const v = upstream.headers.get(h);
    if (v) res.setHeader(h, v);
  }
  res.type(record.mimeType);
  observeBytes?.(0);
  if (!upstream.body) return res.end();
  await new Promise<void>((resolve) => {
    const stream = Readable.fromWeb(upstream.body as any);
    if (observeBytes) {
      let bytes = 0;
      stream.on('data', (chunk: Buffer) => observeBytes(bytes += chunk.length));
    }
    stream.on('error', () => {
      res.destroy();
      resolve();
    });
    res.on('close', () => {
      stream.destroy();
      resolve();
    });
    stream.pipe(res);
  });
}

async function mountedCopyFile(remotePath: string) {
  const root = await mountedShareRoot();
  const candidate = path.resolve(root, remotePath);
  if (!withinDirectory(root, candidate)) return null;
  const resolved = await fs.promises.realpath(candidate);
  return withinDirectory(root, resolved) && (await fs.promises.stat(resolved)).isFile() ? resolved : null;
}

/** Opens the stored bytes of an upload already authorized by the caller. */
export async function openStoredUpload(db: NewsroomDatabase, config: Pick<AppConfig, 'dataDir'>, record: UploadRecord, range?: string): Promise<
  { kind: 'file'; path: string } | { kind: 'stream'; response: globalThis.Response } | null
> {
  const local = localPathOf(config, record);
  if (local) return { kind: 'file', path: local };
  const managed = managedMediaReference(db, record);
  if (managed) return { kind: 'stream', response: await accessManagedMedia(db, record, managed, range) };
  const copies = db.copiesOf(record.id).filter((c) => c.state === 'DONE' && c.remotePath);
  for (const copy of copies) {
    try {
      if (copy.target === 'dropbox') {
        const client = dropboxClient(db);
        if (client) return { kind: 'stream', response: await client.download(copy.remotePath!, range) };
      } else if (copy.target === 'gdrive') {
        const response = await downloadDriveCopy(db, copy.remotePath!, range);
        if (response) return { kind: 'stream', response };
      } else if (process.env.SHARE_DIRECTORY) {
        const resolved = await mountedCopyFile(copy.remotePath!);
        if (resolved) return { kind: 'file', path: resolved };
      }
    } catch (err) {
      logger.warn('reading a storage copy failed', { target: copy.target, upload: record.id, error: String(err) });
    }
  }
  return null;
}

/** Do not fetch entire remote videos (or ask a bridge to restore a file) just to fill a grid. */
async function renderUploadPreview(db: NewsroomDatabase, config: AppConfig, req: Request, record: UploadRecord) {
  if (!ALLOWED_UPLOAD_TYPES[record.mimeType]) return null;
  const smallImage = record.mimeType.startsWith('image/') && record.sizeBytes > 0 && record.sizeBytes <= thumbnailInputLimit;
  const managed = managedMediaReference(db, record);
  if (managed) {
    const response = await managedMediaThumbnail(db, req, managed);
    if (response) return thumbnailFromResponse(response);
    return smallImage ? thumbnailFromResponse(await accessManagedMedia(db, record, managed, undefined, req), record.mimeType) : null;
  }
  if (record.storedName && path.basename(record.storedName) !== record.storedName) return null;
  const local = localPathOf(config, record);
  if (local) return thumbnailFromFile(local, record.mimeType, config.mediaTranscription?.ffmpeg);
  for (const copy of db.copiesOf(record.id)) {
    if (copy.state !== 'DONE' || !copy.remotePath) continue;
    if (copy.target === 'share' && process.env.SHARE_DIRECTORY) {
      const file = await mountedCopyFile(copy.remotePath).catch(() => null);
      if (file) return thumbnailFromFile(file, record.mimeType, config.mediaTranscription?.ffmpeg);
    }
    const provider = copy.target === 'dropbox' ? dropboxClient(db) : copy.target === 'gdrive' ? driveClient(db) : null;
    const response = await provider?.thumbnail(copy.remotePath).catch(() => null);
    if (response) return thumbnailFromResponse(response);
  }
  if (!smallImage) return null;
  const source = await openStoredUpload(db, config, record);
  if (!source) return null;
  return source.kind === 'stream' ? thumbnailFromResponse(source.response, record.mimeType)
    : thumbnailFromFile(source.path, record.mimeType, config.mediaTranscription?.ffmpeg);
}

/** Sends an uploaded file or asks a legacy bridge to fetch it and the browser to retry. */
export async function sendStoredFile(db: NewsroomDatabase, config: AppConfig, req: Request, res: Response, record: UploadRecord, HttpError: Deps['HttpError'], observeBytes?: (count: number) => void) {
  const managed = managedMediaReference(db, record);
  if (managed) {
    try { return await pipeRemote(await accessManagedMedia(db, record, managed, req.get('Range'), req), res, record, observeBytes); }
    catch (error) {
      if (error instanceof UploadError) throw new HttpError(error.status, error.message);
      throw error;
    }
  }
  const range = typeof req.headers.range === 'string' ? req.headers.range : undefined;
  const source = await openStoredUpload(db, config, record, range);
  if (source?.kind === 'file') return res.type(record.mimeType).sendFile(source.path, { dotfiles: 'allow' });
  if (source?.kind === 'stream') return pipeRemote(source.response, res, record, observeBytes);
  // Legacy bridge fetches retain a local file. Remote-primary uploads remain remote.
  if (record.remotePrimary) throw new HttpError(503, 'تعذر الوصول إلى ملف الوسائط في التخزين الخارجي', 'PRIMARY_MEDIA_UNAVAILABLE');
  const share = db.copiesOf(record.id).find((c) => c.target === 'share' && c.state === 'DONE' && c.remotePath);
  if (share && shareMode(db) === 'bridge') {
    const state = db.shareFetchState(record.id);
    if (state?.state === 'FAILED') throw new HttpError(404, `تعذر جلب الملف من المجلد المشترك: ${state.error || 'غير موجود'}`, 'SHARE_FETCH_FAILED');
    db.requestShareFetch(record.id);
    res.setHeader('Retry-After', '5');
    throw new HttpError(503, bridgeOnline(db) ? 'يُجلب الملف من المجلد المشترك الآن؛ أعد المحاولة بعد لحظات' : 'الملف في المجلد المشترك وجسر مدار غير متصل الآن', 'SHARE_FETCHING');
  }
  throw new HttpError(404, 'الملف غير موجود');
}

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

function hashToken(token: string) {
  return crypto.createHash('sha256').update(token).digest('hex');
}

export function storageStatus(db: NewsroomDatabase, req: Request, includeSensitive = true): StorageStatus {
  const s = settingsOf(db);
  const dbx = dropboxCredentials(db);
  const gd = driveCredentials(db);
  const hb = bridgeHeartbeat(db);
  const q = db.copyQueueSummary();
  const delivery = includeSensitive ? readMetaJson<NonNullable<StorageStatus['lastBackupDelivery']>>(db, 'backup_last_delivery') : null;
  return {
    lastCopies: includeSensitive ? db.lastStorageCopies() : undefined,
    lastBackupDelivery: delivery && delivery.target && delivery.target === s.primaryBackups &&
      (delivery.status === 'ok' || delivery.status === 'failed') && typeof delivery.at === 'string' && Number.isFinite(Date.parse(delivery.at))
      ? { target: delivery.target, status: delivery.status, at: new Date(delivery.at).toISOString(), external: delivery.external === true } : undefined,
    primaryMedia: s.primaryMedia,
    primaryBackups: s.primaryBackups,
    dropbox: {
      enabled: s.dropbox.enabled, connected: !!dbx, managedByEnvironment: !!dbx?.fromEnv,
      account: includeSensitive ? dbx?.account : undefined,
      accountMode: includeSensitive && dbx ? (dbx.creds.useTeamSpace ? 'team-space' : dbx.creds.teamMemberId && !dbx.creds.automaticTeamMember ? 'member' : 'automatic') : undefined,
      root: includeSensitive ? (dropboxPath(s.dropbox.rootPath) || '/') : undefined,
      lastError: includeSensitive ? lastErrors.dropbox : undefined,
    },
    gdrive: {
      enabled: s.gdrive.enabled, connected: !!gd, managedByEnvironment: driveManagedByEnvironment(),
      account: includeSensitive ? gd?.account : undefined,
      serviceAccount: includeSensitive ? !!process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim() : false,
      browseEnabled: !process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim() || !!(s.gdrive.serviceBrowseEnabled && s.gdrive.rootFolderId),
      root: includeSensitive ? (s.gdrive.rootFolderId ? 'مجلد ' + s.gdrive.rootFolderId.slice(0, 8) + '…' : s.gdrive.rootName) : undefined,
      lastError: includeSensitive ? (!gd && process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim() ? 'إعداد حساب خدمة Google Drive على الخادم غير صالح' : lastErrors.gdrive) : undefined,
    },
    share: {
      enabled: s.share.enabled,
      mode: shareMode(db),
      bridgeOnline: bridgeOnline(db),
      bridgeLastSeen: includeSensitive ? hb?.at : undefined,
      bridgeVersion: includeSensitive ? hb?.version : undefined,
      writeProbe: includeSensitive ? hb?.writeProbe : undefined,
      lastReceipt: includeSensitive ? readMetaJson<{ uploadId: string; at: string }>(db, 'storage.bridge.receipt') ?? undefined : undefined,
      hasBridgeToken: includeSensitive ? !!db.getMeta('storage.bridge.tokenHash') : false,
      displayPath: includeSensitive ? s.share.displayPath : undefined,
      indexedFiles: includeSensitive ? db.shareIndexCount() : 0,
      indexedAt: includeSensitive ? (db.getMeta('storage.share.indexedAt') || undefined) : undefined,
    },
    isLocal: isLocalRequest(db, req),
    queue: includeSensitive ? { pending: q.pending, failed: q.failed, done: q.done } : { pending: 0, failed: 0, done: 0 },
  };
}

function primaryMediaPlace(db: NewsroomDatabase, req: Request, record: UploadRecord, local: boolean, copies: ReturnType<NewsroomDatabase['copiesOf']>): MediaStoragePlace | undefined {
  if (local) return { provider: 'local' };
  if (!record.remotePrimary) return undefined;
  const managed = managedMediaReference(db, record);
  if (managed) return managedMediaPlace(db, req, record, managed);
  const saved = copies.find(copy => copy.state === 'DONE');
  if (!saved) return undefined;
  const provider = saved.target === 'share' ? 'nas' : saved.target;
  return { provider, path: provider === 'dropbox' || (provider === 'nas' && isLocalRequest(db, req)) ? saved.remotePath : undefined };
}

/** Pending Google sign-ins (state → who asked and with which keys). */
const driveStates = new Map<string, { clientId: string; clientSecret: string; redirectUri: string; userId: string; expires: number }>();

function publicOrigin(config: AppConfig, req: Request): string {
  return (config.appUrl || `${req.protocol}://${req.get('host')}`).replace(/\/+$/, '');
}

export function registerStorageRoutes(app: Express, deps: Deps) {
  const { db, config, HttpError, wrap, audit } = deps;
  const admin = requirePermission('system.settings');
  const str = (v: unknown, max = 500) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

  app.get('/api/v1/media/files/:id/thumbnail', requirePermission('media.view'), wrap(async (req: Request, res: Response) => {
    res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; sandbox" });
    const record = downloadableMediaUpload(db, req.auth!, req.params.id);
    if (!record) throw new HttpError(404, 'الملف غير موجود');
    const bytes = await renderUploadPreview(db, config, req, record).catch(error => {
      if (error instanceof UploadError && error.status === 404) throw new HttpError(404, 'الملف غير موجود');
      return null;
    });
    if (!bytes) return res.status(204).end();
    res.type('image/jpeg').send(bytes);
  }));

  app.get('/api/v1/storage/status', (req, res) => {
    if (!req.auth) throw new HttpError(401, 'يجب تسجيل الدخول أولاً', 'UNAUTHENTICATED');
    const isAdmin = req.auth.can('system.settings');
    if (!isAdmin && !req.auth.can('media.view') && !req.auth.can('media.upload')) {
      throw new HttpError(403, 'صلاحياتك لا تسمح بعرض حالة التخزين.', 'FORBIDDEN');
    }
    res.json({ success: true, data: storageStatus(db, req, isAdmin) });
  });

  app.get('/api/v1/storage/locations/:id', requirePermission('media.view'), (req, res) => {
    const record = downloadableMediaUpload(db, req.auth!, req.params.id);
    if (!record) throw new HttpError(404, 'الملف غير موجود');
    const localNetwork = isLocalRequest(db, req);
    const local = !!localPathOf(config, record);
    const copies = db.copiesOf(record.id);
    const data: StorageLocations = {
      local,
      primary: primaryMediaPlace(db, req, record, local, copies),
      copies: copies.map((c) => ({
        target: c.target,
        state: c.state,
        path: c.target === 'dropbox' || (c.target === 'share' && localNetwork) ? c.remotePath : undefined,
      })),
    };
    res.setHeader('Cache-Control', 'private, no-store');
    res.json({ success: true, data });
  });

  /** Where the copies of some library files are (for the badges in the library). */
  app.post('/api/v1/storage/copies', requirePermission('media.view'), requireModule('media'), (req, res) => {
    const ids: string[] = Array.isArray(req.body?.ids) ? req.body.ids.filter((x: unknown): x is string => typeof x === 'string' && /^[A-Za-z0-9_-]+$/.test(x)).slice(0, 1000) : [];
    const requested = [...new Set(ids)];
    const map = db.copiesFor(requested);
    const inventory = req.body?.inventory === true;
    const data: Record<string, StorageCopy[]> = {};
    const locations: Record<string, StorageLocations> = {};
    const allowed = downloadableMediaUploads(db, req.auth!, inventory ? requested : [...map.keys()]);
    for (const [id, record] of allowed) {
      const copiesForUpload = map.get(id) ?? [];
      const copies = copiesForUpload.map(c => ({ target: c.target, state: c.state, path: c.target === 'gdrive' ? undefined : c.remotePath, error: c.error }));
      data[id] = copies;
      if (inventory) {
        const local = !!localPathOf(config, record);
        locations[id] = { local, copies, primary: primaryMediaPlace(db, req, record, local, copiesForUpload) };
      }
    }
    res.json({ success: true, data, ...(inventory ? { locations } : {}) });
  });

  // --- Dropbox --------------------------------------------------------------

  app.post('/api/v1/storage/dropbox/team-members', admin, dropboxTeamDirectory(() => dropboxCredentials(db)?.creds));

  app.post('/api/v1/storage/dropbox/verify', admin, wrap(async (req: Request, res: Response) => {
    const check = req.body?.check;
    if (check !== 'connection' && check !== 'permissions') throw new HttpError(400, 'فحص Dropbox غير صالح');
    const root = dropboxPath(settingsOf(db).dropbox.rootPath);
    const creds = dropboxCredentials(db)?.creds;
    const data: DropboxVerification = { credentials: 'not_configured' };
    data.root = root || '/';
    if (creds?.appKey && creds.appSecret && creds.refreshToken) {
      // Use a fresh client so a cached access token cannot hide stale saved credentials.
      const client = new DropboxClient(creds);
      const signal = AbortSignal.timeout(10_000);
      data.credentials = await dropboxCheck(async () => {
        const account = await client.account(signal);
        data.account = account.name;
        data.teamMemberId = account.teamMemberId;
      }, 'credentials');
      if (data.credentials === 'verified') {
        data.folder = await dropboxCheck(() => client.list(root, 1, signal), 'folder');
        if (check === 'permissions' && data.folder === 'verified') {
          [data.read, data.write, data.folderWrite] = await Promise.all([
            dropboxCheck(() => client.verifyScope('files.content.read', signal), 'scope'),
            dropboxCheck(() => client.verifyScope('files.content.write', signal), 'scope'),
            root && (creds.useTeamSpace || data.teamMemberId)
              ? dropboxCheck(() => client.verifyFolderWriteAccess(root, signal), 'folder')
              : undefined,
          ]);
        }
      }
    }
    res.json({ success: true, data });
  }));

  app.post('/api/v1/storage/dropbox/authorize-url', admin, (req, res) => {
    const appKey = str(req.body?.appKey, 100);
    if (!validDropboxAppKey(appKey)) throw new HttpError(400, 'مفتاح تطبيق Dropbox غير صالح');
    res.json({ success: true, data: { url: dropboxAuthorizeUrl(appKey) } });
  });

  app.post(
    '/api/v1/storage/dropbox/connect',
    admin,
    wrap(async (req: Request, res: Response) => {
      if (dropboxCredentials(db)?.fromEnv) throw new HttpError(409, 'مفاتيح Dropbox محددة في إعدادات الخادم ولا تُغيّر من هنا');
      const appKey = str(req.body?.appKey, 100);
      const appSecret = str(req.body?.appSecret, 200);
      const code = str(req.body?.code, 400);
      const suppliedToken = typeof req.body?.refreshToken === 'string' ? req.body.refreshToken.trim() : '';
      if (!appKey || !appSecret) throw new HttpError(400, 'أدخل App key وApp secret للتطبيق.');
      if (Boolean(code) === Boolean(suppliedToken) || suppliedToken.length > 4096) throw new HttpError(400, 'أدخل رمز الموافقة أو Refresh token وفق طريقة الربط التي اخترتها.');
      if (!validDropboxAppKey(appKey)) throw new HttpError(400, 'مفتاح تطبيق Dropbox غير صالح');
      const accountMode = req.body?.accountMode === undefined ? 'automatic' : req.body.accountMode;
      const teamMemberId = typeof req.body?.teamMemberId === 'string' ? req.body.teamMemberId.trim() : undefined;
      if (accountMode !== 'automatic' && accountMode !== 'member' && accountMode !== 'team-space') throw new HttpError(400, 'طريقة اختيار حساب Dropbox غير صالحة.');
      if (accountMode === 'member' && !validDropboxTeamMemberId(teamMemberId)) throw new HttpError(400, 'أدخل معرّف عضو فريق Dropbox بصيغة dbmid:.');
      const creds: DropboxCredentials = { appKey, appSecret, refreshToken: suppliedToken, teamMemberId: accountMode === 'member' ? teamMemberId : undefined, useTeamSpace: accountMode === 'team-space' || undefined };
      const settings = settingsOf(db);
      const root = dropboxPath(settings.dropbox.rootPath);
      let client: DropboxClient;
      let account: Awaited<ReturnType<DropboxClient['account']>>;
      let folderNeedsSetup = false;
      try {
        if (code) ({ refreshToken: creds.refreshToken } = await exchangeAuthorizationCode(appKey, appSecret, code));
        client = new DropboxClient(creds);
        const signal = AbortSignal.timeout(12_000);
        account = await client.account(signal);
        try {
          await client.list(root, 1, signal);
        } catch (err) {
          if (!root || !(err instanceof DropboxError) || !/^path\/(not_found|not_folder)(\/|$)/.test(err.summary || '')) throw err;
          // A new connection can be saved before the library folder exists.
          await client.list('', 1, signal);
          folderNeedsSetup = true;
        }
        await client.verifyScope('files.content.read', signal);
        if (settings.dropbox.enabled || settings.primaryMedia === 'dropbox') {
          await client.verifyScope('files.content.write', signal);
          if (account.rootNamespaceId && !folderNeedsSetup) await client.verifyFolderWriteAccess(root, signal);
        }
      } catch (err) {
        if (err instanceof DropboxError) {
          if (suppliedToken && err.summary === 'invalid_client') throw new HttpError(400, 'لم يقبل Dropbox بيانات التطبيق. راجع App key وApp secret.');
          if (suppliedToken && err.summary === 'invalid_grant') throw new HttpError(400, 'تعذر تجديد الوصول. تحقق أن Refresh token ساري المفعول وصادر للتطبيق نفسه.');
          if (/^path\/no_permission(\/|$)/.test(err.summary || '')) throw new HttpError(400, 'الحساب المختار لا يملك الإذن المطلوب في مجلد Dropbox المحفوظ.');
          throw new HttpError(err.status >= 500 || err.status === 429 ? 503 : 400, err.message);
        }
        throw new HttpError(503, 'تعذر اتصال الخادم بـ Dropbox. تحقق من اتصال الخادم بالإنترنت وأعد المحاولة.');
      }
      creds.teamMemberId = account.teamMemberId;
      creds.teamRootNamespaceId = account.rootNamespaceId;
      creds.automaticTeamMember = account.teamMemberId && accountMode !== 'member' ? true : undefined;
      db.setMeta('storage.dropbox.credentials', JSON.stringify({ creds, account: account.name, connectedAt: new Date().toISOString() }));
      clients.dropbox = { key: hashToken(JSON.stringify(creds)), client };
      delete lastErrors.dropbox;
      audit(req.auth!.user, 'STORAGE_CONNECTED', 'SETTINGS', 'dropbox', 'SECURITY', `ربط Dropbox بحساب ${account.name}`, req.ip);
      const status = storageStatus(db, req);
      if (folderNeedsSetup) status.dropbox.folderNeedsSetup = true;
      res.json({ success: true, data: status });
    })
  );

  app.post('/api/v1/storage/dropbox/disconnect', admin, (req, res) => {
    if (dropboxCredentials(db)?.fromEnv) throw new HttpError(409, 'مفاتيح Dropbox محددة في إعدادات الخادم ولا تُغيّر من هنا');
    db.setMeta('storage.dropbox.credentials', '');
    clients.dropbox = undefined;
    audit(req.auth!.user, 'STORAGE_DISCONNECTED', 'SETTINGS', 'dropbox', 'SECURITY', 'فصل Dropbox', req.ip);
    res.json({ success: true, data: storageStatus(db, req) });
  });

  // --- Google Drive ---------------------------------------------------------

  app.post('/api/v1/storage/gdrive/verify', admin, wrap(async (req: Request, res: Response) => {
    const creds = driveCredentials(db)?.creds;
    if (!creds || !('clientEmail' in creds)) throw new HttpError(409, 'اضبط بيانات حساب خدمة Google Drive على الخادم أولًا');
    const folderId = str(req.body?.folderId, 201);
    if (!/^[A-Za-z0-9_-]{5,200}$/.test(folderId)) throw new HttpError(400, 'أدخل معرّف مجلد Drive المشترك');
    try {
      const folder = await serviceDriveRoot(db, new DriveClient(creds), folderId);
      res.json({ success: true, data: { account: creds.clientEmail, folderName: folder.name, canAddChildren: folder.canAddChildren } });
    } catch (error) {
      if (error instanceof DriveError) {
        if (error.status === 404) throw new HttpError(404, 'تعذّر فتح المجلد. تحقق من المعرّف ومشاركة المجلد مع حساب الخدمة.');
        throw new HttpError(error.status === 401 ? 502 : error.status, error.message);
      }
      throw new HttpError(502, 'تعذّر الاتصال بخدمة Google Drive');
    }
  }));

  app.post('/api/v1/storage/gdrive/authorize-url', admin, (req, res) => {
    if (config.isProduction && !config.appUrl) throw new HttpError(409, 'اضبط عنوان النظام APP_URL قبل ربط Google Drive.');
    if (driveManagedByEnvironment()) throw new HttpError(409, 'مفاتيح Google Drive محددة في إعدادات الخادم ولا تُغيّر من هنا');
    const clientId = str(req.body?.clientId, 300);
    const clientSecret = str(req.body?.clientSecret, 300);
    if (!/^[\w.-]+\.apps\.googleusercontent\.com$/.test(clientId) || !clientSecret) throw new HttpError(400, 'معرّف عميل Google وسرّه مطلوبان (المعرّف ينتهي بـ apps.googleusercontent.com)');
    const state = crypto.randomBytes(24).toString('base64url');
    const redirectUri = `${publicOrigin(config, req)}/api/v1/storage/gdrive/callback`;
    for (const [k, v] of driveStates) if (v.expires < Date.now()) driveStates.delete(k);
    driveStates.set(state, { clientId, clientSecret, redirectUri, userId: req.auth!.user.id, expires: Date.now() + 15 * 60_000 });
    res.json({ success: true, data: { url: driveAuthorizeUrl(clientId, redirectUri, state), redirectUri } });
  });

  // Google sends the administrator back here after they approve access.
  app.get(
    '/api/v1/storage/gdrive/callback',
    wrap(async (req: Request, res: Response) => {
      const state = str(req.query.state, 100);
      const pending = driveStates.get(state);
      driveStates.delete(state);
      const back = (result: string) => res.redirect(`/settings?storage=${result}`);
      if (!pending || pending.expires < Date.now() || req.auth?.user.id !== pending.userId || !req.auth.can('system.settings')) return back('gdrive-expired');
      if (req.query.error || !req.query.code || driveManagedByEnvironment()) return back('gdrive-denied');
      try {
        const { refreshToken } = await exchangeDriveCode(pending.clientId, pending.clientSecret, str(req.query.code, 1000), pending.redirectUri);
        const creds = { clientId: pending.clientId, clientSecret: pending.clientSecret, refreshToken };
        const account = await new DriveClient(creds).account().catch(() => ({ name: 'Google Drive' }));
        db.setMeta('storage.gdrive.credentials', JSON.stringify({ creds, account: account.name, connectedAt: new Date().toISOString() }));
        delete lastErrors.gdrive;
        audit(req.auth.user, 'STORAGE_CONNECTED', 'SETTINGS', 'gdrive', 'SECURITY', `ربط Google Drive بحساب ${account.name}`, req.ip);
        return back('gdrive-connected');
      } catch (err) {
        logger.warn('google drive connection failed', { error: String((err as any)?.detail || err) });
        return back('gdrive-failed');
      }
    })
  );

  app.post('/api/v1/storage/gdrive/disconnect', admin, (req, res) => {
    if (driveManagedByEnvironment()) throw new HttpError(409, 'مفاتيح Google Drive محددة في إعدادات الخادم ولا تُغيّر من هنا');
    db.setMeta('storage.gdrive.credentials', '');
    clients.gdrive = undefined;
    audit(req.auth!.user, 'STORAGE_DISCONNECTED', 'SETTINGS', 'gdrive', 'SECURITY', 'فصل Google Drive', req.ip);
    res.json({ success: true, data: storageStatus(db, req) });
  });

  // --- Searching and bringing files in ------------------------------------

  const cloudOr404 = (provider: string): CloudProviderId => {
    if (provider !== 'dropbox' && provider !== 'gdrive') throw new HttpError(404, 'المسار غير موجود');
    if (!(provider === 'dropbox' ? dropboxCredentials(db) : driveCredentials(db))) throw new HttpError(409, `${CLOUD_NAMES[provider]} غير مفعّل أو غير مربوط`);
    if (provider === 'gdrive' && process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim()) {
      const { serviceBrowseEnabled, rootFolderId } = settingsOf(db).gdrive;
      if (!serviceBrowseEnabled || !rootFolderId) throw new HttpError(403, 'تصفح مجلد Google Drive غير متاح في المكتبة');
    }
    return provider;
  };
  const cloudError = (err: unknown) => {
    if (err instanceof DropboxError || err instanceof DriveError) throw new HttpError([403, 404, 422].includes(err.status) ? err.status : 502, err.message);
    throw err;
  };

  app.get('/api/v1/storage/library/roots', requirePermission('media.view'), requireModule('media'), (req, res) => {
    res.set('Cache-Control', 'private, no-store').json({ data: libraryFolders(db, req.auth!).map(r => r.info) });
  });
  app.get('/api/v1/storage/library/files', requirePermission('media.view'), requireModule('media'),
    wrap(async (req: Request, res: Response) => {
      try {
        const data = await readLibraryFolder(db, req.auth!, req.query, { dropboxClient, driveClient });
        res.set('Cache-Control', 'private, no-store').json({ data });
      } catch (error) {
        if (error instanceof UploadError) throw new HttpError(error.status, error.message);
        cloudError(error);
      }
    }));

  for (const action of ['thumbnail', 'download']) {
    app.get('/api/v1/storage/library/' + action, requirePermission('media.view'), requireModule('media'),
      wrap(async (req: Request, res: Response) => {
        res.set({ 'Cache-Control': 'private, no-store', 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer' });
        try {
          const { entry, destination, folder, response, sourceId } = await resolveLibraryFile(db, req.auth!, req.query,
            { dropboxClient, driveClient }, action === 'thumbnail');
          if (action === 'thumbnail') {
            const jpeg = response && await thumbnailFromResponse(response);
            if (!jpeg) return res.status(204).end();
            return res.type('image/jpeg').send(jpeg);
          }
          const stream = destination
            ? streamDestination(destination, folder, { name: entry.name, folder: false, size: entry.size, modifiedAt: entry.modifiedAt || '' }, db)
            : Readable.fromWeb(response!.body! as Parameters<typeof Readable.fromWeb>[0]);
          res.attachment(entry.name).type('application/octet-stream');
          await pipeline(stream, res);
          if (req.method === 'GET') audit(req.auth!.user, 'STORAGE_FILE_DOWNLOAD', destinationAuditEntity, sourceId, 'INFO',
            [folder, entry.name].filter(Boolean).join('/'), req.ip);
        } catch (error) {
          if (res.headersSent || res.destroyed) return;
          if (error instanceof UploadError) throw new HttpError(error.status, error.message);
          cloudError(error);
        }
      }));
  }

  async function searchDrive(query: string) {
    const client = driveClient(db)!;
    const root = process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim() ? await serviceDriveRoot(db, client) : undefined;
    return client.search(query, 50, root);
  }

  // Registered before the /:provider routes, which would otherwise take «share».
  app.get('/api/v1/storage/share/search', requirePermission('media.view'), requireModule('media'), (req, res) => {
    const s = settingsOf(db).share;
    if (!s.enabled) throw new HttpError(409, 'المجلد المشترك غير مفعّل');
    const query = str(req.query.q, 200);
    if (query.length < 2) throw new HttpError(400, 'اكتب حرفين على الأقل للبحث');
    res.json({ success: true, data: db.searchShareIndex(query).filter(r => !isNasBackupPath(r.path)).map((r) => ({ ref: r.path, name: r.name, path: r.path, size: r.sizeBytes, modifiedAt: r.modifiedAt, supported: !!mimeForName(r.name) })) });
  });

  app.get(
    '/api/v1/storage/:provider/search',
    requirePermission('media.view'), requireModule('media'),
    wrap(async (req: Request<Record<string, string>>, res: Response) => {
      const provider = cloudOr404(req.params.provider);
      const query = str(req.query.q, 200);
      if (query.length < 2) throw new HttpError(400, 'اكتب حرفين على الأقل للبحث');
      try {
        const items =
          provider === 'dropbox'
            ? (await dropboxClient(db)!.search(query, dropboxPath(settingsOf(db).dropbox.rootPath))).filter(e => !e.isFolder && inDropboxFolder(e.path, settingsOf(db).dropbox.rootPath)).map((e) => ({ ref: e.path, name: e.name, path: e.path, size: e.size, modifiedAt: e.modifiedAt }))
            : (await searchDrive(query)).map((e) => ({ ref: e.id, name: e.name, path: e.name, size: e.size, modifiedAt: e.modifiedAt }));
        res.json({ success: true, data: items.map((i) => ({ ...i, supported: !!mimeForName(i.name) })) });
      } catch (err) {
        cloudError(err);
      }
    })
  );

  app.get(
    '/api/v1/storage/:provider/list',
    requirePermission('media.view'), requireModule('media'),
    wrap(async (req: Request<Record<string, string>>, res: Response) => {
      const provider = cloudOr404(req.params.provider);
      const at = str(req.query.at, 1000);
      try {
        if (provider === 'dropbox') {
          const root = dropboxPath(settingsOf(db).dropbox.rootPath);
          const folder = at ? dropboxPath(at) : root;
          if (!inDropboxFolder(folder, root)) throw new HttpError(403, 'المجلد خارج نطاق Dropbox المخصص للمكتبة');
          const pageLimit = 1000;
          const entries = await dropboxClient(db)!.list(folder, pageLimit + 1, AbortSignal.timeout(10_000));
          res.json({ success: true, data: { at: folder, hasMore: entries.length > pageLimit, items: entries.slice(0, pageLimit).map((e) => ({ ref: e.path, name: e.name, path: e.path, size: e.size, modifiedAt: e.modifiedAt, isFolder: e.isFolder, supported: !e.isFolder && !!mimeForName(e.name) })) } });
        } else {
          const client = driveClient(db)!;
          const root = process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim() ? await serviceDriveRoot(db, client) : undefined;
          const folder = /^[A-Za-z0-9_-]{5,200}$/.test(at) ? at : root?.id || await driveRootId(db, client);
          if (root && folder !== root.id) {
            const entry = await client.get(folder);
            await client.assertInFolder(entry, root);
            if (!entry.isFolder) throw new HttpError(400, 'اختر مجلدًا من Google Drive');
          }
          const { entries, hasMore } = await client.list(folder);
          res.json({ success: true, data: { at: folder, hasMore, items: entries.map((e) => ({ ref: e.id, name: e.name, path: e.name, size: e.size, modifiedAt: e.modifiedAt, isFolder: e.isFolder, supported: !e.isFolder && !!mimeForName(e.name) })) } });
        }
      } catch (err) {
        cloudError(err);
      }
    })
  );

  /** Makes a cloud file part of the library without copying it to the server. */
  app.post(
    '/api/v1/storage/:provider/import',
    requireModule('media'),
    requirePermission('media.upload'),
    wrap(async (req: Request<Record<string, string>>, res: Response) => {
      if (!req.auth!.moduleAllowsNewWork('media', req.auth!.user.stationId)) throw new HttpError(403, 'إضافة مواد جديدة متوقفة في هذه المحطة');
      const provider = req.params.provider === 'share' ? 'share' : cloudOr404(req.params.provider);
      const ref = str(req.body?.ref, 1000);
      if (!ref) throw new HttpError(400, 'الملف المطلوب غير محدد');
      let name = '';
      let size = 0;
      try {
        if (provider === 'dropbox') {
          const root = dropboxPath(settingsOf(db).dropbox.rootPath).toLowerCase();
          const p = dropboxPath(ref);
          // Search covers the station folder only; refuse paths outside it.
          if (root && !p.toLowerCase().startsWith(root + '/')) throw new HttpError(403, 'الملف خارج مجلد المحطة في Dropbox');
          let entry;
          try {
            entry = await dropboxClient(db)!.metadata(p, AbortSignal.timeout(10_000));
          } catch (error) {
            if (error instanceof DropboxError && /^path\/not_found/.test(error.summary || '')) throw new HttpError(404, 'الملف غير موجود في Dropbox');
            throw error;
          }
          if (entry.isFolder || entry.path.toLowerCase() !== p.toLowerCase()) throw new HttpError(400, 'اختر ملفًا موجودًا داخل مجلد Dropbox');
          name = entry.name;
          size = entry.size;
        } else if (provider === 'gdrive') {
          if (!/^[A-Za-z0-9_-]{5,200}$/.test(ref)) throw new HttpError(400, 'معرّف الملف غير صالح');
          const client = driveClient(db)!;
          const entry = await client.get(ref);
          if (process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim()) await client.assertInFolder(entry, await serviceDriveRoot(db, client));
          if (entry.isFolder) throw new HttpError(400, 'اختر ملفاً لا مجلداً');
          name = entry.name;
          size = entry.size;
        } else {
          const s = settingsOf(db).share;
          if (!s.enabled || shareMode(db) === 'none') throw new HttpError(409, 'المجلد المشترك غير مفعّل');
          const entry = db.getShareIndexEntry(ref);
          if (!entry || isNasBackupPath(entry.path)) throw new HttpError(404, 'الملف غير موجود في فهرس المجلد المشترك');
          name = entry.name;
          size = entry.sizeBytes;
        }
      } catch (err) {
        cloudError(err);
      }
      const mimeType = mimeForName(name);
      if (!mimeType) throw new HttpError(415, 'نوع الملف غير مدعوم في المكتبة');
      const record: UploadRecord = {
        id: newId('upl'),
        storedName: '',
        originalName: name,
        mimeType,
        sizeBytes: size,
        uploadedBy: req.auth!.user.id,
        createdAt: new Date().toISOString(),
        localEvicted: true,
      };
      db.insertUpload(record);
      db.queueCopy(record.id, provider, 'DONE', provider === 'dropbox' ? dropboxPath(ref) : ref);
      res.status(201).json({ success: true, data: { id: record.id, url: `${MEDIA_FILE_URL_PREFIX}${record.id}`, mimeType, sizeBytes: size, originalName: name } });
    })
  );

  // --- Administration -------------------------------------------------------

  app.get('/api/v1/storage/queue', admin, (_req, res) => {
    res.json({ success: true, data: db.copyQueueSummary() });
  });

  app.post('/api/v1/storage/queue/retry', admin, (req, res) => {
    const n = db.retryFailedCopies();
    audit(req.auth!.user, 'STORAGE_RETRY', 'SETTINGS', 'storage', 'INFO', `إعادة محاولة نسخ ${n} ملف`, req.ip);
    res.json({ success: true, data: { retried: n } });
  });

  app.post('/api/v1/storage/sync-now', admin, wrap(async (req: Request, res: Response) => {
    const done = await runStorageSync(db, config);
    res.json({ success: true, data: { done, status: storageStatus(db, req) } });
  }));

  /** A new token for «جسر مدار»; shown once, only its hash is kept. */
  app.post('/api/v1/storage/bridge/token', admin, (req, res) => {
    const token = `mdb_${crypto.randomBytes(32).toString('base64url')}`;
    db.setMeta('storage.bridge.tokenHash', hashToken(token));
    db.setMeta('storage.bridge.heartbeat', '');
    db.setMeta('storage.bridge.receipt', '');
    audit(req.auth!.user, 'BRIDGE_TOKEN_CREATED', 'SETTINGS', 'bridge', 'SECURITY', 'إصدار رمز جديد لجسر مدار (الرمز السابق لم يعد صالحاً)', req.ip);
    res.json({ success: true, data: { token } });
  });

  /** The bridge program itself, to copy to a computer inside the network. */
  app.get('/api/v1/storage/bridge/program', admin, (_req, res) => {
    const file = path.join(process.cwd(), 'bridge', 'madar-bridge.mjs');
    if (!fs.existsSync(file)) throw new HttpError(404, 'ملف الجسر غير موجود في هذا التثبيت');
    res.setHeader('Content-Disposition', 'attachment; filename="madar-bridge.mjs"');
    res.type('text/javascript').sendFile(file, { dotfiles: 'allow' });
  });

  app.post('/api/v1/storage/bridge/revoke', admin, (req, res) => {
    db.setMeta('storage.bridge.tokenHash', '');
    db.setMeta('storage.bridge.receipt', '');
    db.setMeta('storage.bridge.heartbeat', '');
    audit(req.auth!.user, 'BRIDGE_TOKEN_REVOKED', 'SETTINGS', 'bridge', 'SECURITY', 'إلغاء رمز جسر مدار', req.ip);
    res.json({ success: true });
  });

  // --- «جسر مدار» (the bridge program on the local network) ----------------

  const bridgeOnly = (req: Request, _res: Response, next: NextFunction) => {
    const header = req.get('authorization') || '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const expected = db.getMeta('storage.bridge.tokenHash');
    const ok = !!token && !!expected && crypto.timingSafeEqual(Buffer.from(hashToken(token)), Buffer.from(expected.padEnd(64, '0').slice(0, 64)));
    if (!ok) return next(new HttpError(401, 'رمز الجسر غير صالح', 'BRIDGE_UNAUTHORIZED'));
    next();
  };

  app.post('/api/v1/bridge/heartbeat', bridgeOnly, (req, res) => {
    const at = new Date().toISOString();
    const version = str(req.body?.version, 20);
    const previous = bridgeHeartbeat(db);
    const writeProbe = typeof req.body?.writeOk === 'boolean' ? { ok: req.body.writeOk, at }
      : previous?.version === version ? previous?.writeProbe : undefined;
    db.setMeta('storage.bridge.heartbeat', JSON.stringify({ at, version, writeProbe }));
    const s = settingsOf(db).share;
    res.json({ success: true, data: { enabled: s.enabled, serverVersion: BRIDGE_VERSION } });
  });

  app.get('/api/v1/bridge/jobs', bridgeOnly, (_req, res) => {
    const s = settingsOf(db).share;
    const copies = s.enabled
      ? db.dueCopies('share', 5).map((c) => {
          const u = db.getUpload(c.uploadId);
          return u ? { uploadId: u.id, name: safeFileName(u.originalName), folder: datedFolder(new Date(u.createdAt)), size: u.sizeBytes } : null;
        }).filter(Boolean)
      : [];
    res.json({ success: true, data: { copies, fetches: s.enabled ? db.pendingShareFetches(5) : [] } });
  });

  app.get('/api/v1/bridge/files/:id', bridgeOnly, wrap(async (req: Request<Record<string, string>>, res: Response) => {
    const record = /^[A-Za-z0-9_-]+$/.test(req.params.id) ? db.getUpload(req.params.id) : null;
    if (!record) throw new HttpError(404, 'الملف غير موجود');
    res.setHeader('Content-Disposition', 'attachment');
    await sendStoredFile(db, config, req, res, record, HttpError);
  }));

  app.post('/api/v1/bridge/copies/:id', bridgeOnly, (req: Request<Record<string, string>>, res) => {
    const id = req.params.id;
    const p = str(req.body?.path, 1000).replace(/\\/g, '/');
    const copy = db.copiesOf(id).find(item => item.target === 'share');
    if (!copy || copy.state === 'DONE') return res.json({ success: true });
    if (req.body?.ok === true && p && !p.split('/').includes('..')) {
      db.transaction(() => {
        db.finishCopy(id, 'share', p);
        db.setMeta('storage.bridge.receipt', JSON.stringify({ uploadId: id, at: new Date().toISOString() }));
      });
      maybeEvict(db, config, id);
    } else {
      db.failCopy(id, 'share', str(req.body?.error, 300) || 'تعذر الحفظ في المجلد المشترك');
    }
    res.json({ success: true });
  });

  /** The bridge sends a file someone asked for from the shared folder; it becomes the server's copy. */
  app.put('/api/v1/bridge/fetches/:id', bridgeOnly, wrap(async (req: Request<Record<string, string>>, res: Response) => {
    const record = /^[A-Za-z0-9_-]+$/.test(req.params.id) ? db.getUpload(req.params.id) : null;
    if (!record) throw new HttpError(404, 'الملف غير موجود');
    if (record.remotePrimary) {
      req.resume();
      throw new HttpError(409, 'هذا الملف محفوظ في التخزين الخارجي الأساسي');
    }
    if (req.get('x-fetch-error')) {
      let fetchError = req.get('x-fetch-error')!;
      try { fetchError = decodeURIComponent(fetchError); } catch { /* preserve raw header text if percent-encoding is malformed */ }
      db.finishShareFetch(record.id, str(fetchError, 300));
      req.resume();
      return res.json({ success: true });
    }
    const ext = ALLOWED_UPLOAD_TYPES[record.mimeType] || path.extname(record.originalName).slice(1).replace(/[^a-z0-9]/gi, '') || 'bin';
    const storedName = record.storedName || `${record.id}.${ext}`;
    const dir = uploadsDir(config.dataDir);
    await fs.promises.mkdir(dir, { recursive: true });
    const finalPath = path.join(dir, storedName);
    const declared = Number(req.get('content-length'));
    if (declared > config.mediaMaxUploadBytes * 4) {
      req.resume();
      throw new HttpError(413, 'الملف أكبر من المسموح');
    }
    const tmp = `${finalPath}.${newId('bridge')}.part`;
    let size = 0;
    const limit = new Transform({
      transform(chunk: Buffer, _encoding, done) {
        size += chunk.length;
        if (size > config.mediaMaxUploadBytes * 4) {
          done(new HttpError(413, 'الملف أكبر من المسموح'));
        } else {
          done(null, chunk);
        }
      },
    });
    const body = new PassThrough();
    const failedBody = (error: Error) => body.destroy(error);
    const abortedBody = () => body.destroy(new Error('Bridge fetch was interrupted'));
    req.once('error', failedBody);
    req.once('aborted', abortedBody);
    try {
      await pipeline(req.pipe(body), limit, fs.createWriteStream(tmp, { flags: 'wx' }));
      if (!size || (Number.isFinite(declared) && size !== declared)) throw new HttpError(400, 'حجم الملف المستلم غير مطابق');
      await validateUploadSignature(tmp, record.mimeType, size);
      await fs.promises.rename(tmp, finalPath);
    } catch (error) {
      await fs.promises.rm(tmp, { force: true }).catch(() => undefined);
      if (error instanceof UploadError) throw new HttpError(error.status, error.message);
      throw error;
    } finally {
      req.unpipe(body);
      req.off('error', failedBody);
      req.off('aborted', abortedBody);
    }
    db.updateUploadStorage(record.id, storedName, size);
    db.setUploadEvicted(record.id, false);
    db.finishShareFetch(record.id);
    res.json({ success: true });
  }));

  app.post('/api/v1/bridge/index', bridgeOnly, (req, res) => {
    const files = Array.isArray(req.body?.files) ? req.body.files.slice(0, 5000) : [];
    const scanStartedAt = str(req.body?.scanStartedAt, 40);
    if (!scanStartedAt || Number.isNaN(Date.parse(scanStartedAt))) throw new HttpError(400, 'بداية الفهرسة مطلوبة');
    const rows = files
      .filter((f: any) => typeof f?.path === 'string' && f.path.length <= 1000 && !isNasBackupPath(f.path) && !f.path.split(/[\\/]/).includes('..'))
      .map((f: any) => ({
        path: f.path.replace(/\\/g, '/'),
        name: str(f.name || path.posix.basename(f.path.replace(/\\/g, '/')), 300),
        sizeBytes: Math.max(0, Number(f.size) || 0),
        modifiedAt: typeof f.modifiedAt === 'string' ? f.modifiedAt.slice(0, 40) : undefined,
      }));
    db.indexShareFiles(rows, scanStartedAt, req.body?.finished === true);
    res.json({ success: true, data: { indexed: db.shareIndexCount() } });
  });
}
