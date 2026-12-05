import fs from 'node:fs/promises';
import { withStorageProvider, nativeStorageClient } from './mediaStorageAccounts';
import type { MediaDestination, DestinationEntry } from './mediaDestinations';
import type { NewsroomDatabase } from './db';
import type { DriveClient } from './gdrive';
import { DropboxError } from './dropbox';
import { UploadError } from './uploads';

const pathFor = (d: MediaDestination, ...parts: string[]) => [d.root, ...parts].filter(Boolean).map(p => '/' + p).join('');

async function driveFolder(client: DriveClient, start: string, path: string) {
  const root = await client.get(start);
  if (!root.isFolder || root.trashed) throw new UploadError(404, 'مجلد حساب Drive غير متاح');
  let id = root.id;
  for (const part of path.split('/').filter(Boolean)) {
    const page = await client.list(id, part);
    const matches = page.entries.filter(entry => entry.name === part && entry.isFolder);
    if (page.hasMore || matches.length > 1) throw new UploadError(409, 'تعذّر تحديد مجلد Drive بدقة');
    if (!matches.length) throw new UploadError(404, 'المجلد غير موجود في Drive');
    id = matches[0].id;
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

export function changeNativeDestination(db: NewsroomDatabase, d: MediaDestination, folder: string, name: string,
  operation: string, targetFolder?: string, targetName?: string) {
  return withStorageProvider(async () => {
    const c = nativeStorageClient(db, d.remote);
    if (operation === 'remove-empty-folder') throw new UploadError(400, 'احذف المجلد من خدمة التخزين بعد التحقق من محتوياته');
    const isDelete = operation === 'delete-file';
    if (c.provider === 'dropbox') {
      const path = pathFor(d, folder, name);
      if (operation === 'mkdir') return c.client.createFolder(path);
      if (isDelete) {
        const entry = await c.client.metadata(path);
        if (entry.isFolder) throw new UploadError(400, 'اختر ملفًا لتنفيذ هذا الإجراء');
        return c.client.deleteEntry(entry.id);
      }
      return c.client.move(path, pathFor(d, targetFolder ?? folder, targetName ?? name));
    }
    const parent = await drivePath(c, d, folder);
    if (operation === 'mkdir') { await c.client.folder(name, parent); return; }
    const entry = await resolveDriveFile(c.client, parent, name);
    if (!entry) throw new UploadError(404, 'العنصر غير موجود');
    if (entry.isFolder) throw new UploadError(400, 'اختر ملفًا لتنفيذ هذا الإجراء');
    if (isDelete) return c.client.updateEntry(entry.id, { trashed: true });
    if (targetFolder !== undefined) {
      const to = await drivePath(c, d, targetFolder);
      if (await resolveDriveFile(c.client, to, name)) throw new UploadError(409, 'يوجد ملف بالاسم نفسه');
      return c.client.updateEntry(entry.id, { from: parent, to });
    }
    if (targetName && await resolveDriveFile(c.client, parent, targetName)) throw new UploadError(409, 'الاسم الجديد موجود في المجلد');
    return c.client.updateEntry(entry.id, { name: targetName });
  });
}
