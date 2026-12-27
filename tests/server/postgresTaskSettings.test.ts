import { expect, it, vi } from 'vitest';
import { executeBusiness } from '../../src/server/postgres/businessOperations';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { SyncService } from '../../src/server/sync';
import type { SyncOp } from '../../src/shared/collections';
import { createTestServer } from '../helpers';

const pgTest = it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql');

pgTest('only an enrolled task upsert reuses settings from its locked authorization read', async () => {
  const { db, config, close } = await createTestServer();
  const statements = vi.spyOn(PostgresDatabase.prototype, 'query');
  try {
    const actor = { userId: db.findUserIdByEmail('admin@akhbar.tv')!, sessionId: 'settings-test' };
    db.createSession(actor.sessionId, actor.userId, 60_000, undefined, undefined);
    const sync = new SyncService(db, config.dataDir);
    const id = 'settings-task';
    const task: SyncOp = { c: 'tasks', id, op: 'upsert',
      d: { id, title: 'مهمة اختبار الإعدادات', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' } };
    const run = (op = task, experimentalTaskSync = true) => executeBusiness<'sync'>(db, sync,
      { actor, command: { kind: 'sync', input: { op } }, experimentalTaskSync });
    const reads = () => statements.mock.calls.filter(([sql, args]) =>
      args?.[0] === 'settings' && /^\s*SELECT \* FROM entities WHERE collection/i.test(sql)).length;
    const singleton = () => db.getRow('settings', 'singleton');
    const list = () => db.listCollection('settings');
    const probe = (check: () => void, op = task, enrolled = true) => {
      const apply = vi.spyOn(sync, 'applyBusinessOperation').mockImplementationOnce(() => {
        statements.mockClear();
        check();
        return { ok: false, code: 'INVALID', message: 'probe' };
      });
      try {
        run(op, enrolled);
        expect(apply).toHaveBeenCalledOnce();
      } finally { apply.mockRestore(); }
    };

    statements.mockClear();
    expect(run().result.ok).toBe(true);
    expect(reads()).toBe(0);
    const original = singleton()!;
    const write = (label: string) => db.writeRow('settings', 'singleton',
      { ...original.d, marker: { label } }, original.p, actor.userId);
    const baseline = write('original');
    db.writeRow('settings', 'legacy', { id: 'legacy' }, original.p - 1, actor.userId);
    const ordered = list();
    const profile = vi.spyOn(db, 'syncAccessRows');
    try {
      probe(() => {
        singleton()!.d.marker.label = 'edited copy';
        list().at(-1)!.d.marker.label = 'another copy';
        expect(singleton()).toEqual(baseline);
        expect(list()).toEqual(ordered);
        expect(reads()).toBe(0);
      });
      expect(profile.mock.results[0].value.settings).toEqual(baseline.d);
    } finally { profile.mockRestore(); }

    const uncached = () => {
      singleton();
      list();
      expect(reads()).toBe(2);
    };
    statements.mockClear();
    uncached();
    probe(uncached, task, false);
    probe(uncached, { c: 'tasks', id, op: 'delete' });
    probe(uncached, { c: 'news', id, op: 'upsert' });
    probe(() => {
      expect(() => db.transaction(() => { throw new Error('savepoint'); })).toThrow('savepoint');
      uncached();
    });

    const changed = write('next transaction');
    probe(() => {
      expect(singleton()).toEqual(changed);
      expect(reads()).toBe(0);
      expect(() => db.transaction(() => {
        const edited = write('savepoint');
        expect(singleton()).toEqual(edited);
        expect(list().at(-1)).toEqual(edited);
        throw new Error('rollback');
      })).toThrow('rollback');
      expect(singleton()).toEqual(changed);
      expect(list().at(-1)).toEqual(changed);
    });
    probe(() => {
      db.deleteRow('settings', 'singleton', actor.userId);
      expect(singleton()).toBeNull();
      expect(list().map(row => row.id)).toEqual(['legacy']);
    });
    probe(() => {
      expect(singleton()).toBeNull();
      expect(list().map(row => row.id)).toEqual(['legacy']);
      expect(reads()).toBe(0);
      expect(db.getRow('settings', 'singleton', true)?.deleted).toBe(true);
      db.deleteCollections(['settings']);
      expect(list()).toEqual([]);
    });
    probe(() => {
      expect(singleton()).toBeNull();
      expect(list()).toEqual([]);
      expect(reads()).toBe(0);
    });
  } finally {
    statements.mockRestore();
    close();
  }
});
