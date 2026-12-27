import { expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { SINGLETON_ID } from '../../src/shared/collections';
import { createTestServer } from '../helpers';

it('saves an ordinary task and edits a programme without fetching the on-air lock', async () => {
  const { db, config, close } = await createTestServer();
  const read = vi.spyOn(db, 'getRow');
  try {
    const auth = buildAuthContext(db, db.getRow('users', 'usr-1')!.d, 'guard-task');
    const sync = new SyncService(db, config.dataDir);
    const program = db.getRow('programs', 'prg-2')!;
    db.writeRow('broadcastState', SINGLETON_ID, { liveLock: true }, 0, auth.user.id);
    read.mockClear();
    const id = 'test-broadcast-guard-task';
    expect(sync.applyBusinessOperation(auth, {
      c: 'tasks', op: 'upsert', id,
      d: { id, title: 'تكليف اختبار الحفظ', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' },
    })).toMatchObject({ ok: true, row: { id } });
    expect(sync.applyBusinessOperation(auth, {
      c: 'programs', op: 'upsert', id: program.id, baseV: program.v,
      d: { ...program.d, name: 'اسم البرنامج الجديد', deletedAt: null },
    })).toMatchObject({ ok: true, row: { d: { name: 'اسم البرنامج الجديد' } } });
    expect(read.mock.calls.filter(([c]) => c === 'broadcastState')).toHaveLength(0);
  } finally { read.mockRestore(); close(); }
});

it('rechecks the on-air lock on direct and soft deletions and leaves locked programmes and episodes intact', async () => {
  const { db, config, close } = await createTestServer();
  const read = vi.spyOn(db, 'getRow');
  try {
    const auth = buildAuthContext(db, db.getRow('users', 'usr-1')!.d, 'guard-delete');
    const sync = new SyncService(db, config.dataDir);
    db.writeRow('broadcastState', SINGLETON_ID, { liveLock: true }, 0, auth.user.id);
    for (const [c, id] of [['programs', 'prg-2'], ['episodes', 'ep-102']] as const) {
      const original = db.getRow(c, id)!;
      for (const op of ['delete', 'upsert'] as const) {
        read.mockClear();
        const result = sync.applyBusinessOperation(auth, {
          c, id, op, baseV: original.v,
          ...(op === 'upsert' ? { d: { ...original.d, deletedAt: new Date().toISOString() } } : {}),
        });
        expect(result).toMatchObject({ ok: false, code: 'FORBIDDEN', message: expect.stringContaining('قفل البث المباشر') });
        expect(read.mock.calls.filter(([collection, key]) => collection === 'broadcastState' && key === SINGLETON_ID)).toHaveLength(1);
        expect(db.getRow(c, id)).toEqual(original);
      }
    }
    db.writeRow('broadcastState', SINGLETON_ID, { liveLock: false }, 0, auth.user.id);
    expect(sync.applyBusinessOperation(auth, { c: 'episodes', op: 'delete', id: 'ep-102' })).toMatchObject({ ok: true });
    expect(db.getRow('episodes', 'ep-102')).toBeFalsy();
  } finally { read.mockRestore(); close(); }
});
