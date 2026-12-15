import { beforeEach, expect, test, vi } from 'vitest';
import type { MediaFolder } from '../../src/shared/mediaFolders';
import { ensureLibraryDay, ensureLibraryPath, libraryDayFolder, libraryDayPath } from '../../src/services/mediaLibraryDay';

const db = vi.hoisted(() => ({
  rows: [] as MediaFolder[],
  entry: 'first',
  confirm: vi.fn(async (_collection: string, _id: string) => ({ ok: true })),
}));
vi.mock('../../src/services/dataStore', () => ({
  dataStore: {
    workspaceEntryScope: () => db.entry,
    get: () => db.rows,
    set: (_key: string, rows: MediaFolder[]) => { db.rows = rows; },
    awaitWrite: db.confirm,
    hasPendingWrite: () => false,
  },
}));
const me = { id: 'reporter', stationId: 'gaza' };
const save = () => ensureLibraryDay('2026/12/15', me, () => me);
beforeEach(() => {
  db.rows = [];
  db.entry = 'first';
  db.confirm.mockClear();
});

test('uses the station calendar across midnight and zero pads month and day', () => {
  const time = Date.parse('2026-12-31T22:15:00Z');
  expect(libraryDayPath('Asia/Gaza', time)).toBe('2027/01/01');
  expect(libraryDayPath(undefined, time)).toBe('2026/12/31');
});

test('retains a selected library root, rejects missing or foreign roots and reuses the same normalized path', async () => {
  db.rows = [{ id: 'root', stationId: 'gaza', ownerId: me.id, name: 'المجموعة' },
    { id: 'other', stationId: 'other', ownerId: 'o', name: 'أخرى' }];
  for (const id of ['lost', 'other']) await expect(ensureLibraryPath('Audio', id, me, () => me)).rejects.toThrow('محطتك');
  await expect(ensureLibraryPath('Audio/../video', 'root', me, () => me)).rejects.toThrow('صالح');
  expect(db.rows).toHaveLength(2);
  const id = await ensureLibraryPath('Audio/النشرة', 'root', me, () => me);
  expect(await ensureLibraryPath('audio/النشرة', 'root', me, () => me)).toBe(id);
  expect(db.rows).toHaveLength(4);
  expect(db.rows[2].parentId).toBe('root');
  expect(db.rows[3].parentId).toBe(db.rows[2].id);
});

test('creates one hierarchy per station without reviving deleted or unrelated folders', async () => {
  db.rows = [
    { id: 'other', stationId: 'other', ownerId: 'o', name: '2026' },
    { id: 'removed', stationId: 'gaza', ownerId: 'o', name: '2026', deletedAt: '2026-12-01' },
    { id: 'nested', stationId: 'gaza', ownerId: 'o', name: '2026', parentId: 'parent' },
  ];
  const day = await save();
  expect(await save()).toBe(day);
  expect(db.rows.slice(3).map(row => row.name)).toEqual(['2026', '12', '15']);
  expect(libraryDayFolder(db.rows, 'gaza', '2026/12/15')).toBe(day);
  expect(libraryDayFolder(db.rows, 'other', '2026/12/15')).toBeNull();
  const next = await ensureLibraryDay('2026/12/16', me, () => me);
  expect(next).not.toBe(day);
  expect(db.rows).toHaveLength(7);
});

test('an unconfirmed parent stops filing, and a later confirmed retry reuses it', async () => {
  db.confirm.mockResolvedValueOnce({ ok: false });
  await expect(save()).rejects.toThrow('لم يتأكد');
  expect(db.rows).toHaveLength(1);
  expect(await save()).toBe(db.rows[2].id);
});

test('a different session cannot finish a folder chain begun by another session', async () => {
  db.confirm.mockImplementationOnce(async () => { db.entry = 'second'; return { ok: true }; });
  await expect(save()).rejects.toThrow('تغيّر الحساب');
  expect(db.rows).toHaveLength(1);
});

test('a concurrent winner replaces the refused local folder before its children are made', async () => {
  db.confirm.mockImplementationOnce(async () => {
    db.rows = [{ ...db.rows[0], id: 'confirmed-year', ownerId: 'colleague' }];
    return { ok: false };
  });
  await save();
  expect(db.rows[1].parentId).toBe('confirmed-year');
  expect(db.rows).toHaveLength(3);
});
