import { stationTimeZone } from '../shared/dates';
import { stationWall } from '../shared/stationTime';
import { mediaFolderNameKey, type MediaFolder } from '../shared/mediaFolders';
import { COLLECTIONS } from '../shared/collections';
import { newId } from '../shared/ids';
import { dataStore } from './dataStore';

/** Same calendar and fallback as cloudUploadDayFolder, independent of the device zone. */
export function libraryDayPath(timeZone: string | undefined, at = Date.now()) {
  return stationWall(at, stationTimeZone(timeZone) || 'UTC').date.replaceAll('-', '/');
}

type Station = string | null;
type Identity = { id: string; stationId?: string | null };

function child(rows: MediaFolder[], parent: string | null, station: Station, name: string) {
  return rows.find(row => !row.deletedAt && (row.stationId ?? null) === station &&
    (row.parentId ?? null) === parent && mediaFolderNameKey(row.name) === name);
}

/** Always start at the station root, even when the user browsed yesterday's folder. */
export function libraryDayFolder(rows: MediaFolder[], station: Station, path: string) {
  let parent: string | null = null;
  for (const part of path.split('/')) {
    const match = child(rows, parent, station, part);
    if (!match) return null;
    parent = match.id;
  }
  return parent;
}

/** Create through normal folder writes. Never file in the root after a failed level. */
export async function ensureLibraryDay(path: string, user: Identity, currentUser: () => Identity) {
  const entry = dataStore.workspaceEntryScope(user.id);
  const station = user.stationId ?? null;
  const check = () => {
    const now = currentUser();
    if (!entry || entry !== dataStore.workspaceEntryScope(user.id) ||
        now.id !== user.id || (now.stationId ?? null) !== station) {
      throw new Error('تغيّر الحساب أو المحطة. افتح المكتبة من جديد قبل الحفظ.');
    }
  };
  const key = COLLECTIONS.mediaFolders.storageKey;
  const read = () => dataStore.get<MediaFolder[]>(key, []);
  const parts = path.split('/');
  let parent: string | null = null;
  for (const name of parts) {
    check();
    const rows = read();
    const existing = child(rows, parent, station, name);
    const id = existing?.id ?? newId('media-folder');
    if (!existing) {
      const folder: MediaFolder = { id, name, ownerId: user.id, stationId: station, parentId: parent };
      dataStore.set(key, [...rows, folder]);
    }
    const result = await dataStore.awaitWrite('mediaFolders', id);
    check();
    const confirmed = child(read(), parent, station, name);
    // A concurrent uploader can win the unique sibling name. Use only a synced winner.
    if (!confirmed || (!result.ok && confirmed.id === id) || dataStore.hasPendingWrite('mediaFolders', confirmed.id)) {
      throw new Error('لم يتأكد حفظ مجلد ' + name + '. أعد محاولة حفظ المادة بعد المزامنة دون رفع الملف مجددًا.');
    }
    parent = confirmed.id;
  }
  if (!parent || libraryDayFolder(read(), station, path) !== parent) {
    throw new Error('تغيّر مسار مجلد اليوم. راجع المجلد وأعد الحفظ.');
  }
  return parent;
}
