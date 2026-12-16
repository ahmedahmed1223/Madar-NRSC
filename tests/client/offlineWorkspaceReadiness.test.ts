import { describe, expect, it } from 'vitest';
import { readNoteDrafts, updateNoteDraft } from '../../src/components/notes/personalNotesModel';
import { offlineReadinessLabel, preparedModules } from '../../src/services/offlineWorkspacePreference';
import { DataStore, type Transport } from '../../src/services/dataStore';

describe('personal work continuity', () => {
  it('promotes a legacy draft once and validates concurrent edits separately by id', () => {
    const legacy = { id: 'a', title: 'ملاحظة', body: 'نص', pinned: false, editing: true };
    const migrated = readNoteDrafts(legacy);
    expect(readNoteDrafts(migrated)).toEqual([legacy]);
    const b = { ...legacy, id: 'b' };
    const c = { ...legacy, id: 'c' };
    const three = updateNoteDraft(updateNoteDraft(migrated, b.id, b, null), c.id, c, null);
    const next = updateNoteDraft(three, 'a', { ...legacy, body: 'تعديل' }, legacy);
    expect(() => updateNoteDraft(next, 'a', null, legacy)).toThrow('نافذة أخرى');
    expect(updateNoteDraft(next, 'b', null, b)).toEqual([{ ...legacy, body: 'تعديل' }, c]);
    expect(updateNoteDraft([legacy], 'a', null, legacy)).toBeNull();
  });

  it('names only prepared modules and checks the saved roster independently of permission', () => {
    const ready = preparedModules({ tasks: false, media: false, roster: true }, false, false)
      .filter(module => module.ready).map(module => module.name);
    expect(ready).toEqual(['ملاحظاتي']);
    expect(offlineReadinessLabel(`ready:${ready.join('، ')}`)).toContain('فقط · ملاحظاتي');
  });

  it('does not report success for an empty queue during an outstanding or failed read, or across accounts', async () => {
    let release!: () => void;
    let mode = 'delayed';
    const transport = (async (url: string) => {
      if (url === '/api/v1/data') return { rev: 4, dbId: 'db', collections: {} };
      if (mode === 'delayed') await new Promise<void>(resolve => { release = resolve; });
      if (mode === 'failed') throw new TypeError('offline');
      return { rev: 5, dbId: 'db', changes: [], reset: false };
    }) as Transport;
    const store = new DataStore(transport, false);
    try {
      await store.start('a');
      const delayed = store.verifySync();
      expect(await store.verifySync()).toMatchObject({ pending: 0, current: false });
      mode = 'failed';
      release();
      expect(await delayed).toMatchObject({ pending: 0, current: false });
      await store.pull();
      mode = 'ready';
      expect(await store.verifySync()).toMatchObject({ pending: 0, revision: 5, current: true });
      mode = 'delayed';
      const old = store.verifySync();
      store.stop();
      await store.start('b');
      release();
      expect(await old).toBeNull();
    } finally { store.stop(); }
  });
});
