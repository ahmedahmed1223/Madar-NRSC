import { expect, test } from 'vitest';
import {
  folderHistoryTarget, folderPreferencesKey, navigateFolders, readFolderPreferences,
} from '../../src/components/media/mediaFolderNavigation';

test('isolates preferences by workspace, account and station and tolerates malformed browser data', () => {
  const first = folderPreferencesKey('db', 'reporter', 'north');
  expect(folderPreferencesKey('db2', 'reporter', 'north')).not.toEqual(first);
  expect(folderPreferencesKey('db', 'editor', 'north')).not.toEqual(first);
  expect(folderPreferencesKey('db', 'reporter', 'south')).not.toEqual(first);
  expect(folderPreferencesKey(null, 'reporter', 'north')).toBeNull();
  expect(readFolderPreferences('{')).toEqual(readFolderPreferences(null));
  expect(readFolderPreferences(JSON.stringify({ current: '../bad', pins: ['a', 'a', null, '..', 'b'], width: 9999, hidden: 1 })))
    .toMatchObject({ current: null, pins: ['a', 'b'], width: 360, hidden: false });
});

test('supports root as a destination, skips revoked folders and discards the forward path after branching', () => {
  const ids = new Set(['one', 'two', 'other']);
  let trail = { entries: [null] as (string | null)[], index: 0 };
  for (const folder of ['one', 'one', 'revoked', 'two']) trail = navigateFolders(trail, folder);
  expect(trail.entries).toEqual([null, 'one', 'revoked', 'two']);
  expect(folderHistoryTarget(trail, ids, -1)).toEqual(1);
  trail = { ...trail, index: 1 };
  expect(folderHistoryTarget(trail, ids, -1)).toEqual(0);
  expect(folderHistoryTarget(trail, ids, 1)).toEqual(3);
  trail = navigateFolders(trail, 'other');
  expect(trail.entries).toEqual([null, 'one', 'other']);
  expect(folderHistoryTarget(trail, ids, 1)).toBeUndefined();
  for (let i = 0; i < 100; i++) trail = navigateFolders(trail, String(i));
  expect(trail.entries.length).toBeLessThanOrEqual(50);
  expect(trail.entries[trail.index]).toBe('99');
});
