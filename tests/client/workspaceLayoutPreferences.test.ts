import { expect, it } from 'vitest';
import { cleanLayout, defaultLayout, moveTab, orderedTabs, workspaceLayoutKey } from '../../src/services/workspaceLayoutPreferences';

const records = [{ kind: 'episode', id: 'a' }, { kind: 'program', id: 'a' }, { kind: 'task', id: 'b' }] as const;

it('only keeps eligible references, scoped by database and account', () => {
  expect(workspaceLayoutKey('db', 'a')).not.toBe(workspaceLayoutKey('db', 'b'));
  expect(workspaceLayoutKey('db', 'a')).not.toBe(workspaceLayoutKey('other', 'a'));
  const prefs = cleanLayout({ pinned: ['task:b', 'news:old', 'task:b'], order: ['episode:a', 'unknown'],
    width: 700, tabWidth: -5 }, records);
  expect(prefs).toEqual({ ...defaultLayout, pinned: ['task:b'], order: ['episode:a'] });
  expect(orderedTabs(records, prefs)).toEqual([records[2], records[0], records[1]]);
  expect(cleanLayout(prefs, records.slice(0, 2)).pinned).toEqual([]);
});

it('moves a tab without displacing pinned tabs or changing the original records', () => {
  const prefs = { ...defaultLayout, pinned: ['task:b'] };
  const next = moveTab(records, prefs, 'program:a', 'episode:a');
  expect(orderedTabs(records, next)).toEqual([records[2], records[1], records[0]]);
  expect(moveTab(records, next, 'program:a', 'task:b')).toBe(next);
  expect(moveTab(records, next, 'missing', 'episode:a')).toBe(next);
  expect(orderedTabs(records, defaultLayout)).toEqual(records);
});
