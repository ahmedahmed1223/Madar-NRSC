import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { stationGroupsOf, stationsOf, stationScope } from '../shared/stations';
import { storageOf, datedFolder, usesDatedDestinationFolder } from '../shared/storage';
import { assignedWorkOnly } from '../shared/assignedWork';
import { currentBusinessActor, type AuthContext } from './auth';
import type { NewsroomDatabase } from './db';
import { dropboxPath, type DropboxClient } from './dropbox';
import type { DriveClient } from './gdrive';
import { managedNamesInFolder } from './managedMediaDestination';
import { accessibleDestinations, destinationBinding, listDestination, resolveDestinationUploadStation, type MediaDestination } from './mediaDestinations';
import { driveFolder, thumbnailNativeDestination } from './nativeMediaDestination';
import { nativeStoragePrefix } from './mediaStorageAccounts';
import { isNasBackupPath } from './primaryBackupStorage';
import { cloudUploadDayFolder, driveCredentials, dropboxCredentials, mimeForName, mountedShareRoot, shareMode } from './storage';
import { UploadError } from './uploads';

const limit = 1000;
const valid = (s: unknown): s is string => typeof s === 'string' && !!s && s.length <= 255 && s.trim() === s &&
  !/[\\/:\u0000-\u001f]/.test(s) && s !== '.' && s !== '..' && !isNasBackupPath(s);
type Folder = {
  denied: Set<string>;
  source: string;
  info: { id: string; label: string; provider: string; path: string; binding: string };
  destination?: MediaDestination;
};

/** Resolve the same upload bases as the uploader, never client-supplied provider paths. */
export function libraryFolders(db: NewsroomDatabase, auth: AuthContext) {
  const roots: Folder[] = [];
  if (!auth.can('media.view') || assignedWorkOnly(auth.can) || !auth.moduleAllowed('media')) return roots;
  const system = db.getRow('settings', 'singleton')?.d;
  const settings = storageOf(system);
  const stations = stationsOf(system);
  const scope = stationScope(stations, auth.user, stationGroupsOf(system));
  const denied = new Set(stations.filter(s => !scope.has(s.id) || !auth.moduleAllowed('media', s.id))
    .flatMap(s => [s.name.toLowerCase(), s.id.toLowerCase()]));
  function add(provider: string, label: string, display: string, identity: unknown, destination?: MediaDestination) {
    if (isNasBackupPath(display) || display.split('/').some(segment => denied.has(segment.toLowerCase()))) return;
    const id = destination ? 'destination-' + destination.id : provider;
    const binding = createHash('sha256').update(JSON.stringify([id, identity, display, auth.user.stationId, [...denied].sort()])).digest('hex');
    const source = createHash('sha256').update(JSON.stringify([id, identity, display])).digest('hex');
    roots.push({ info: { id, provider, label, path: display, binding }, destination, denied, source });
  }
  const { dropbox, gdrive, share, primaryMedia } = settings;
  if (dropbox.enabled || primaryMedia === 'dropbox') {
    const account = dropboxCredentials(db);
    const root = dropboxPath(dropbox.rootPath);
    if (account && root) add('dropbox', 'Dropbox', root, [account.connectedAt, account.account, account.creds.teamRootNamespaceId, account.creds.teamMemberId]);
  }
  const service = !!process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim();
  if ((gdrive.enabled || primaryMedia === 'gdrive') && (!service || (gdrive.serviceBrowseEnabled && gdrive.rootFolderId))) {
    const account = driveCredentials(db);
    if (account && (gdrive.rootFolderId || gdrive.rootName)) {
      add('gdrive', 'Google Drive', gdrive.rootFolderId ? 'مجلد الحفظ' : gdrive.rootName, [account.connectedAt, account.account, gdrive.rootFolderId]);
    }
  }
  if ((share.enabled || primaryMedia === 'nas') && shareMode(db) !== 'none') {
    add('share', 'المجلد المشترك', 'مجلد الحفظ', [shareMode(db), share.displayPath]);
  }
  for (const d of accessibleDestinations(db, auth)) {
    if (!d.writable || isNasBackupPath(d.root)) continue;
    add(d.provider, d.label, [d.root, d.uploadBase].filter(Boolean).join('/') || '/', destinationBinding(d), d);
  }
  const primary = primaryMedia === 'nas' ? 'share' : primaryMedia;
  return roots.sort((a, b) => Number(b.info.id === primary) - Number(a.info.id === primary));
}

interface Entry { name: string; isFolder: boolean; size: number; modifiedAt?: string; key?: string; ambiguous?: boolean }
async function sharePage(db: NewsroomDatabase, parts: string[]): Promise<Entry[]> {
  if (shareMode(db) === 'bridge') {
    return db.shareChildren(parts.length ? parts.join('/') + '/' : '', limit + 1).map(row => ({
      name: row.name, isFolder: Boolean(row.dir), size: row.dir ? 0 : row.bytes, modifiedAt: row.modified,
    }));
  }
  const root = await mountedShareRoot();
  const folder = await fs.realpath(path.join(root, ...parts));
  if (folder !== path.join(root, ...parts)) throw new UploadError(403, 'مسار المجلد غير متاح');
  const entries: Entry[] = [];
  for await (const entry of await fs.opendir(folder)) {
    if (!entry.isFile() && !entry.isDirectory()) continue;
    if (!valid(entry.name) || entry.name.endsWith('.part')) continue;
    const stat = await fs.lstat(path.join(folder, entry.name)).catch(() => undefined);
    if (!stat || stat.isSymbolicLink()) continue;
    entries.push({ name: entry.name, isFolder: entry.isDirectory(), size: entry.isDirectory() ? 0 : stat.size, modifiedAt: stat.mtime.toISOString() });
    if (entries.length > limit) break;
  }
  return entries;
}

type Clients = {
  dropboxClient(db: NewsroomDatabase): DropboxClient | null;
  driveClient(db: NewsroomDatabase): DriveClient | null;
};

function assertAccess(db: NewsroomDatabase, auth: AuthContext, root: Folder) {
  const actor = currentBusinessActor(db, { userId: auth.user.id, sessionId: auth.sessionId });
  if (!actor || !libraryFolders(db, actor).some(r => r.info.binding === root.info.binding)) {
    throw new UploadError(403, 'تغيّر نطاق الوصول إلى مجلد الحفظ. حدّث المجلدات.');
  }
}

/** Listing never calls a folder creation, import, watch or catalog operation. */
async function resolveLibraryFolder(db: NewsroomDatabase, auth: AuthContext, query: Record<string, unknown>, clients: Clients) {
  const root = libraryFolders(db, auth).find(r => r.info.id === query.root && r.info.binding === query.binding);
  if (!root) throw new UploadError(404, 'تغيرت وجهة الحفظ أو صلاحياتها. حدّث المجلدات.');
  let parts: unknown;
  try { parts = JSON.parse(String(query.segments ?? '[]')); } catch { parts = null; }
  if (!Array.isArray(parts) || parts.length > 32 || !parts.every(valid) || parts.join('/').length > 1024) {
    throw new UploadError(400, 'مسار مجلد الحفظ غير صالح');
  }
  const hidden = root.denied;
  const d = root.destination;
  const base = d ? d.uploadBase || '' : '';
  const relative = parts.join('/');
  const folder = [base, relative].filter(Boolean).join('/');
  if (parts.some(s => hidden.has(s.toLowerCase()))) throw new UploadError(403, 'المجلد خارج نطاق المحطة');
  let rows: Entry[];
  let known = new Set<string>();
  let hasMore = false;
  if (d) {
    rows = (await listDestination(d, folder, db)).map(row => ({
      name: row.name, isFolder: row.folder, size: row.size, modifiedAt: row.modifiedAt, key: row.name, ambiguous: row.ambiguous,
    }));
    known = managedNamesInFolder(db, d, folder);
    hasMore = rows.length >= limit;
  } else if (root.info.provider === 'dropbox') {
    const directory = dropboxPath(root.info.path, relative);
    const entries = await clients.dropboxClient(db)!.list(directory, limit + 1, AbortSignal.timeout(10000));
    rows = entries.filter(e => e.path.toLowerCase() === dropboxPath(directory, e.name).toLowerCase())
      .map(e => ({ ...e, key: e.path.toLowerCase() }));
    hasMore = entries.length > limit;
  } else if (root.info.provider === 'gdrive') {
    const client = clients.driveClient(db)!;
    const { rootFolderId, rootName } = storageOf(db.getRow('settings', 'singleton')?.d).gdrive;
    let start = rootFolderId;
    if (process.env.GDRIVE_SERVICE_ACCOUNT_JSON?.trim()) await client.sharedFolder(start);
    if (!start) {
      const page = await client.list('root', rootName);
      const matches = page.entries.filter(entry => entry.isFolder && entry.name === rootName);
      if (matches.length > 1 || page.hasMore) throw new UploadError(409, 'حدّد معرّف مجلد الحفظ في إعدادات Drive');
      start = matches[0]?.id;
    }
    const page = start ? await client.list(await driveFolder(client, start, relative)) : { entries: [], hasMore: false };
    rows = page.entries.map(e => ({ ...e, key: e.id }));
    hasMore = page.hasMore;
  } else {
    rows = (await sharePage(db, parts)).map(e => ({ ...e, key: [...parts, e.name].join('/') }));
  }
  // A slow service may return after the operator's station or the root changed.
  assertAccess(db, auth, root);
  if (!d) {
    const target = root.info.provider === 'share' ? 'share' : root.info.provider === 'gdrive' ? 'gdrive' : 'dropbox';
    known = db.managedCopyPaths(target, rows.flatMap(e => e.key && !e.isFolder ? [e.key] : []));
  }
  const items = rows.slice(0, limit).filter(e => valid(e.name) && (e.isFolder
    ? !hidden.has(e.name.toLowerCase())
    : !known.has(e.key!) && !/^upl-[a-f0-9]{32}-/i.test(e.name))).map(e => {
      // Stable across reordering. The reference is never a Drive id or an authorization token.
      const ref = createHash('sha256').update(JSON.stringify([root.source, relative, e.key, e.name, e.size, e.modifiedAt])).digest('hex');
      const mime = mimeForName(e.name);
      const downloadable = !e.isFolder && !e.ambiguous && root.info.provider !== 'share' && !!mime;
      const thumbnail = downloadable && (!d || d.remote.startsWith(nativeStoragePrefix)) && /^(image\/|video\/|application\/pdf$)/.test(mime!);
      return { entry: e, item: {
        ref, name: e.name, path: [...parts, e.name].join('/'), isFolder: e.isFolder, size: e.size,
        modifiedAt: e.modifiedAt, supported: !e.isFolder && !!mime, downloadable, thumbnail,
      } };
    });
  return { root, folder, items, hasMore: hasMore || rows.length > limit };
}

export async function readLibraryFolder(db: NewsroomDatabase, auth: AuthContext, query: Record<string, unknown>, clients: Clients) {
  const { root, items, hasMore } = await resolveLibraryFolder(db, auth, query, clients);
  const d = root.destination;
  const stationId = d ? resolveDestinationUploadStation(db, auth, d) : auth.user.stationId;
  const today = d ? (stationId && usesDatedDestinationFolder(d.provider, '') ? cloudUploadDayFolder(db, root.info.path, stationId) : '')
    : root.info.provider === 'dropbox' ? cloudUploadDayFolder(db, root.info.path, stationId) : datedFolder();
  return { items: items.map(row => row.item), hasMore, today: today ? today.split('/') : undefined };
}

// Coalesce simultaneous thumbnail requests for the same session. Never retain a
// resolved listing: moving an item or restricting the folder invalidates old links.
const pending = new WeakMap<NewsroomDatabase, Map<string, ReturnType<typeof resolveLibraryFolder>>>();
export async function resolveLibraryFile(db: NewsroomDatabase, auth: AuthContext, query: Record<string, unknown>, clients: Clients, thumbnail: boolean) {
  const denied = () => new UploadError(404, 'الملف غير متاح أو تغيّر. حدّث مجلد الحفظ.');
  const current = libraryFolders(db, auth).find(r => r.info.id === query.root);
  if (!current || typeof query.ref !== 'string' || !/^[a-f0-9]{64}$/.test(query.ref)) throw denied();
  const key = JSON.stringify([auth.user.id, auth.sessionId, current.info.binding, query.segments]);
  const requests = pending.get(db) ?? new Map<string, ReturnType<typeof resolveLibraryFolder>>();
  pending.set(db, requests);
  const listing = requests.get(key) ?? resolveLibraryFolder(db, auth, { ...query, binding: current.info.binding }, clients)
    .finally(() => requests.delete(key));
  requests.set(key, listing);
  const { root, folder, items } = await listing;
  const row = items.find(candidate => candidate.item.ref === query.ref);
  if (!row?.item.downloadable || (thumbnail && !row.item.thumbnail)) throw denied();
  const d = root.destination;
  const { entry } = row;
  let response: Response | null = null;
  if (!d && root.info.provider === 'dropbox') {
    const client = clients.dropboxClient(db)!;
    const file = dropboxPath(root.info.path, folder, entry.name);
    response = thumbnail ? await client.thumbnail(file) : await client.download(file);
  } else if (!d && root.info.provider === 'gdrive') {
    const client = clients.driveClient(db)!;
    response = thumbnail ? await client.thumbnail(entry.key!) : await client.download(entry.key!);
  } else if (d && thumbnail) {
    response = await thumbnailNativeDestination(db, d, folder, entry.name);
  }
  try {
    assertAccess(db, auth, root);
    if ((!d || thumbnail) && !response?.body) throw denied();
  } catch (error) {
    await response?.body?.cancel().catch(() => {});
    throw error;
  }
  return { entry, folder, destination: d, response, sourceId: d?.id ?? root.info.id };
}
