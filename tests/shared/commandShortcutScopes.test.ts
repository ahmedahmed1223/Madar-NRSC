import { describe, expect, it } from 'vitest';
import { commandShortcutScopeKey, loadCommandShortcuts, saveCommandShortcuts } from '../../src/services/commandShortcuts';

function mockStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
  };
}
const scope = { userId: 'editor', databaseId: 'office-a' };

describe('personal command pin scopes', () => {
  it('keeps inherited preferences and reset isolated by both database and account', () => {
    const storage = mockStorage();
    const otherDatabase = { ...scope, databaseId: 'office-b' };
    const otherAccount = { ...scope, userId: 'other-editor' };
    expect(commandShortcutScopeKey(scope)).not.toBe(commandShortcutScopeKey(otherDatabase));
    expect(commandShortcutScopeKey(scope)).not.toBe(commandShortcutScopeKey(otherAccount));
    expect(saveCommandShortcuts(scope, ['my-roster'], storage)).toBe(true);
    expect(saveCommandShortcuts(otherDatabase, ['tasks'], storage)).toBe(true);
    expect(saveCommandShortcuts(otherAccount, ['news'], storage)).toBe(true);
    expect(saveCommandShortcuts(scope, [], storage)).toBe(true);
    expect(loadCommandShortcuts(scope, storage)).toEqual([]);
    expect(loadCommandShortcuts(otherDatabase, storage)).toEqual(['tasks']);
    expect(loadCommandShortcuts(otherAccount, storage)).toEqual(['news']);
  });

  it('adopts old screen IDs once after the owning user has a verified database identity', () => {
    const storage = mockStorage();
    const legacy = 'nrcs-command-shortcuts:editor';
    storage.setItem(legacy, '["my-roster","not-a-screen","my-roster"]');
    const unverified = { ...scope, databaseId: null };
    expect(loadCommandShortcuts(unverified, storage)).toEqual([]);
    expect(saveCommandShortcuts(unverified, [], storage)).toBe(false);
    expect(storage.getItem(legacy)).not.toBeNull();
    expect(loadCommandShortcuts(scope, storage)).toEqual(['my-roster']);
    expect(storage.getItem(legacy)).toBeNull();
    expect(loadCommandShortcuts({ ...scope, databaseId: 'office-b' }, storage)).toEqual([]);
    expect(loadCommandShortcuts(scope, storage)).toEqual(['my-roster']);
  });
});
