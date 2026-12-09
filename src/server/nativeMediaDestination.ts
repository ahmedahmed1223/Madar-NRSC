import fs from 'node:fs/promises';
import { withStorageProvider, nativeStorageClient } from './mediaStorageAccounts';
import type { MediaDestination, DestinationEntry, DestinationOperation } from './mediaDestinations';
import type { NewsroomDatabase } from './db';
import type { DriveClient } from './gdrive';
import { DropboxError } from './dropbox';
import { UploadError } from './uploads';

const pathFor = (d: MediaDestination, ...parts: string[]) => [d.root, ...parts].filter(Boolean).map(p => '/' + p).join('');

async function driveFolder(client: DriveClient, start: string, path: string, createMissing = false) {
  const root = await client.get(start);
  if (!root.isFolder || root.trashed) throw new UploadError(404, 'مجلد حساب Drive غير متاح');
  let id = root.id;
  for (const part of path.split('/').filter(Boolean)) {
    const page = await client.list(id, part);
    const matches = page.entries.filter(entry => entry.name === part && entry.isFolder);
    if (page.hasMore || matches.length > 1) throw new UploadError(409, 'تعذّر تحديد مجلد Drive بدقة');
    if (matches.length) {
      id = matches[0].id;
    } else {
      if (!createMissing) throw new UploadError(404, 'المجلد غير موجود في Drive');
      if (page.entries.some(entry => entry.name === part)) throw new UploadError(409, 'يوجد ملف باسم المجلد المطلوب.');
      id = await client.createFolder(part, id);
    }
  }
  return id;
}

function drivePath(connection: { client: DriveClient; folderId: string }, d: MediaDestination, folder: string) {
  return driveFolder(connection.client, connection.folderId, [d.root, folder].filter(Boolean).join('/'));
}

async function resolveDriveFile(client: DriveClient, parent: string, name: string) {
  const page = await client.list(parent, name);
  const matches = page.entries.filter(entry => entry.name === name);
  if (page.hasMore || matches.length > 1) throw new UploadError(409, 'تعذّر تحديد الملف أو المجلد بدقة');
  return matches[0];
}

export function listNativeDestination(db: NewsroomDatabase, d: MediaDestination, folder: string): Promise<DestinationEntry[]> {
  return withStorageProvider(async () => {
    const c = nativeStorageClient(db, d.remote);
    const rows = c.provider === 'gdrive'
      ? (await c.client.list(await drivePath(c, d, folder))).entries
      : await c.client.list(pathFor(d, folder), 1000, AbortSignal.timeout(15_000));
    return rows.map(entry => ({ name: entry.name, folder: entry.isFolder, size: entry.size, modifiedAt: entry.modifiedAt || '' }));
  });
}

export function findNativeDestinationEntry(db: NewsroomDatabase, d: MediaDestination, folder: string, name: string): Promise<DestinationEntry | undefined> {
  return withStorageProvider(async () => {
    const c = nativeStorageClient(db, d.remote);
    const entry = c.provider === 'gdrive'
      ? await resolveDriveFile(c.client, await drivePath(c, d, folder), name)
      : await c.client.metadata(pathFor(d, folder, name)).catch(error => {
        if (error instanceof DropboxError && error.status === 404) return undefined;
        throw error;
      });
    if (!entry || entry.name !== name) return undefined;
    return { name: entry.name, folder: entry.isFolder, size: entry.size, modifiedAt: entry.modifiedAt || '' };
  });
}

export function uploadNativeDestination(db: NewsroomDatabase, d: MediaDestination, folder: string, local: string, name: string) {
  return withStorageProvider(async () => {
    const c = nativeStorageClient(db, d.remote);
    const { size } = await fs.stat(local);
    if (c.provider === 'dropbox') {
      const entry = await c.client.upload(local, pathFor(d, folder, name), size, false);
      return entry.name;
    }
    const parent = await drivePath(c, d, folder);
    if (await resolveDriveFile(c.client, parent, name)) throw new UploadError(409, 'يوجد ملف بالاسم نفسه');
    await c.client.upload(local, parent, name, size, 'application/octet-stream');
    return name;
  });
}

export function readNativeDestination(db: NewsroomDatabase, d: MediaDestination, folder: string, name: string, range?: string) {
  return withStorageProvider(async () => {
    const c = nativeStorageClient(db, d.remote);
    if (c.provider === 'dropbox') return c.client.download(pathFor(d, folder, name), range);
    const entry = await resolveDriveFile(c.client, await drivePath(c, d, folder), name);
    if (!entry || entry.isFolder) throw new UploadError(404, 'الملف غير موجود');
    return c.client.download(entry.id, range);
  });
}

const driveRepairs = new WeakMap<NewsroomDatabase, Map<string, Promise<void>>>();

export async function repairNativeDriveRoot(db: NewsroomDatabase, d: MediaDestination) {
  const pending = driveRepairs.get(db) ?? new Map<string, Promise<void>>();
  driveRepairs.set(db, pending);
  const previous = pending.get(d.remote) ?? Promise.resolve();
  const repair = previous.catch(() => {}).then(() => withStorageProvider(async () => {
    const connection = nativeStorageClient(db, d.remote);
    if (connection.provider !== 'gdrive') throw new UploadError(400, 'استعادة هذا المسار متاحة لوجهات Drive.');
    await driveFolder(connection.client, connection.folderId, d.root, true);
  }));
  pending.set(d.remote, repair);
  try { await repair; }
  finally { if (pending.get(d.remote) === repair) pending.delete(d.remote); }
}

export function createMissingNativeDropboxRoot(db: NewsroomDatabase, d: MediaDestination) {
  return withStorageProvider(async () => {
    const connection = nativeStorageClient(db, d.remote);
    if (connection.provider !== 'dropbox') throw new UploadError(400, 'اختر حساب Dropbox لإعداد هذا المجلد.');
    const { client } = connection;
    const signal = AbortSignal.timeout(30_000);
    let path = '';
    for (const part of d.root.split('/').filter(Boolean)) {
      path += '/' + part;
      const exists = await client.metadata(path, signal).catch(error => {
        if (error instanceof DropboxError && error.status === 404 && /^path\/not_found(\/|$)/.test(error.summary || '')) return undefined;
        throw error;
      });
      if (exists) {
        if (!exists.isFolder) throw new UploadError(409, 'يوجد ملف باسم المجلد المطلوب.');
        continue;
      }
      try { await client.createFolder(path, signal); }
      catch (error) {
        if (!(error instanceof DropboxError && /^path\/conflict\/folder(\/|$)/.test(error.summary || ''))) throw error;
        if (!(await client.metadata(path, signal)).isFolder) throw error;
      }
    }
  });
}

async function copyDriveFolder(client: DriveClient, from: string, parent: string, name: string) {
  // Read the tree first to enforce the copy limit without leaving partial destinations.
  const files: { id: string; parent: string; name: string; folder: boolean }[] = [];
  const pending = [from];
  while (pending.length) {
    const sourceParent = pending.shift()!;
    const page = await client.list(sourceParent);
    if (page.hasMore || files.length + page.entries.length > 500) {
      throw new UploadError(400, 'يحتوي هذا المجلد على أكثر من 500 عنصر. انسخ المجلدات الفرعية كلًا على حدة.');
    }
    const names = new Set<string>();
    for (const entry of page.entries) {
      if (names.has(entry.name)) throw new UploadError(409, 'يتضمن المجلد أسماء مكررة. ميّزها في Drive قبل النسخ.');
      names.add(entry.name);
      files.push({ id: entry.id, parent: sourceParent, name: entry.name, folder: entry.isFolder });
      if (entry.isFolder) pending.push(entry.id);
    }
  }
  const root = await client.createFolder(name, parent);
  const targets = new Map([[from, root]]);
  try {
    for (const entry of files) {
      const target = targets.get(entry.parent)!;
      if (entry.folder) targets.set(entry.id, await client.createFolder(entry.name, target));
      else await client.copyEntry(entry.id, target, entry.name);
    }
  } catch (error) {
    try { await client.updateEntry(root, { trashed: true }); }
    catch { throw new UploadError(502, 'تعذّر إتمام النسخ وإزالة المجلد الناتج. راجع محتويات المجلد في Drive.'); }
    throw error;
  }
}

export function changeNativeDestination(db: NewsroomDatabase, d: MediaDestination, folder: string, name: string,
  operation: DestinationOperation, targetFolder: string, targetName: string) {
  return withStorageProvider(async () => {
    const connection = nativeStorageClient(db, d.remote);
    const remove = operation.startsWith('delete-');
    const copy = operation.startsWith('copy-');
    const expectsFolder = operation.endsWith('-folder');
    if (connection.provider === 'dropbox') {
      const path = pathFor(d, folder, name);
      if (operation === 'mkdir') return connection.client.createFolder(path);
      const entry = await connection.client.metadata(path);
      if (entry.isFolder !== expectsFolder) throw new UploadError(409, 'تغيّر نوع العنصر. حدّث المجلد ثم أعد المحاولة.');
      if (remove) return connection.client.deleteEntry(entry.id);
      const target = pathFor(d, targetFolder, targetName);
      return copy ? connection.client.copy(path, target) : connection.client.move(path, target);
    }
    const client = connection.client;
    const parent = await drivePath(connection, d, folder);
    if (operation === 'mkdir') return client.createFolder(name, parent);
    const entry = await resolveDriveFile(client, parent, name);
    if (!entry) throw new UploadError(404, 'العنصر غير موجود');
    if (entry.isFolder !== expectsFolder) throw new UploadError(409, 'تغيّر نوع العنصر. حدّث المجلد ثم أعد المحاولة.');
    if (remove) return client.updateEntry(entry.id, { trashed: true });
    const target = targetFolder === folder ? parent : await drivePath(connection, d, targetFolder);
    if (await resolveDriveFile(client, target, targetName)) throw new UploadError(409, 'يوجد عنصر بالاسم نفسه في المجلد المقصود.');
    if (copy) return entry.isFolder ? copyDriveFolder(client, entry.id, target, targetName)
      : client.copyEntry(entry.id, target, targetName);
    return client.updateEntry(entry.id, { name: targetName, ...(parent !== target && { from: parent, to: target }) });
  });
}
