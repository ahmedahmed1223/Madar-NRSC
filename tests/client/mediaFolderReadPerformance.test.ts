import { expect, it } from 'vitest';
import { DataStore } from '../../src/services/dataStore';
import { COLLECTIONS, type EntityRow } from '../../src/shared/collections';
import { collectionSelection } from '../../src/hooks/useCollection';
import { mediaFolderIndex } from '../../src/components/media/mediaFolderNavigation';
import { mediaFolderNameKey, type MediaFolder } from '../../src/shared/mediaFolders';

it('indexes library folders from an unchanged snapshot, retaining duplicate names, orphan roots and live updates', async () => {
  const key = COLLECTIONS.mediaFolders.storageKey;
  const folders = Array.from({ length: 5000 }, (_, i) => ({
    id: 'folder-' + i, name: 'مجلد ' + i % 150, ownerId: 'qa', stationId: i % 2 ? 'station-a' : 'station-b',
    parentId: i < 250 || i === 4999 ? (i === 4999 ? 'absent-parent' : null) : 'folder-' + (i % 250),
    deletedAt: i === 4998 ? '2026-12-30' : undefined,
  } as MediaFolder));
  const rows: EntityRow[] = folders.map((d, p) => ({ c: 'mediaFolders', id: d.id, d, v: 1, p }));
  const store = new DataStore(async () => ({ rev: 1, collections: { mediaFolders: rows } }) as never, false);
  await store.start('test');
  try {
    const legacy = () => {
      const records = store.get<MediaFolder[]>(key, []);
      const folders = records.filter(folder => !folder.deletedAt).sort((a, b) => a.name.localeCompare(b.name, 'ar'));
      const byId = new Map(folders.map(folder => [folder.id, folder]));
      const labels = new Map<string, number>();
      for (const item of folders) {
        const label = (item.parentId ?? '') + '/' + mediaFolderNameKey(item.name);
        labels.set(label, (labels.get(label) ?? 0) + 1);
      }
      const children = new Map<string | null, MediaFolder[]>();
      for (const row of folders) {
        const parent = row.parentId && byId.has(row.parentId) ? row.parentId : null;
        if (!children.has(parent)) children.set(parent, []);
        children.get(parent)!.push(row);
      }
      return { recordCount: records.length, folders, byId, labels, children };
    };
    let reads = 0;
    const selection = collectionSelection(store, ['mediaFolders'], () => {
      reads++;
      return mediaFolderIndex(store.getSnapshot<MediaFolder[]>(key, []));
    });
    const first = selection.getSnapshot();
    expect(first).toEqual(legacy());
    expect(first.children.get(null)?.some(folder => folder.id === 'folder-4999')).toBe(true);
    for (let render = 0; render < 60; render++) expect(selection.getSnapshot()).toBe(first);
    expect(reads).toBe(1);
    expect(first.byId.has('folder-4998')).toBe(false);
    if (process.env.MADAR_FRONTEND_BENCH) {
      const measure = (fn: () => unknown) => {
        const timings = [];
        for (let repetition = 0; repetition < 3; repetition++) {
          const start = performance.now();
          for (let tick = 0; tick < 60; tick++) fn();
          timings.push(performance.now() - start);
        }
        return timings.sort((a, b) => a - b)[1];
      };
      console.log('5000 folders, 60 unchanged synthetic render reads (ms, median of 3):', {
        legacy: measure(legacy), selected: measure(selection.getSnapshot),
      });
    }
    store.set(key, folders.map(folder => folder.id === 'folder-1' ? { ...folder, name: 'اسم معدل' } : folder));
    const updated = selection.getSnapshot();
    expect(reads).toBe(2);
    expect(updated.byId.get('folder-1')?.name).toBe('اسم معدل');
    expect(first.byId.get('folder-1')?.name).toBe(folders[1].name);
  } finally { store.stop(); }
});
