import { expect, it, vi } from 'vitest';
import { buildAuthContext } from '../../src/server/auth';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { SyncService } from '../../src/server/sync';
import { createTestServer } from '../helpers';

const pgTest = it.skipIf(process.env.TEST_DATABASE_ENGINE !== 'postgresql');

pgTest('only the enrolled writer folds task append and audit prepend into their existing writes', async () => {
  const { db, config, close } = await createTestServer();
  const statements = vi.spyOn(PostgresDatabase.prototype, 'query');
  try {
    const admin = db.findUserIdByEmail('admin@akhbar.tv')!;
    const auth = buildAuthContext(db, db.getRow('users', admin)!.d, 'position-test');
    const sync = new SyncService(db, config.dataDir);
    const save = (experimentalTaskSync: boolean, id: string, p?: number, baseV?: number) => {
      const before = db.currentRev();
      const auditPosition = db.positionBounds('auditLogs').min - 1;
      statements.mockClear();
      const result = db.transaction(() => sync.applyBusinessOperation(auth, {
        c: 'tasks', op: 'upsert', id, p, baseV,
        d: { id, title: baseV ? 'عنوان جديد' : 'مهمة اختبار الترتيب', stationId: 'gaza', status: 'TODO', priority: 'NORMAL' },
      }), { experimentalTaskSync });
      const boundsReads = statements.mock.calls.filter(([sql]) => /^\s*SELECT\s+(MIN|MAX)\(position\)/i.test(sql))
        .map(([, values]) => values?.[0]);
      if (result.ok === false) throw new Error(result.message);
      expect(db.getRow('tasks', id)).toEqual(result.row);
      const audits = db.changesSince(before, 10).rows.filter(row => row.c === 'auditLogs');
      expect(audits).toMatchObject([{ p: auditPosition, d: { targetId: id } }]);
      return { boundsReads, row: result.row };
    };

    const first = db.positionBounds('tasks').max + 1;
    expect(save(false, 'ordinary')).toMatchObject({ boundsReads: ['tasks', 'auditLogs'], row: { p: first } });
    db.writeRow('tasks', 'revived', { id: 'revived' }, first + 100, admin);
    db.deleteRow('tasks', 'revived', admin);
    db.writeRow('auditLogs', 'removed', { id: 'removed' }, db.positionBounds('auditLogs').min - 100, admin);
    db.deleteRow('auditLogs', 'removed', admin);

    expect(save(true, 'revived')).toMatchObject({ boundsReads: [], row: { p: first + 1, v: 3 } });
    expect(save(true, 'explicit', -3.25)).toMatchObject({ boundsReads: [], row: { p: -3.25, v: 1 } });
    expect(save(true, 'explicit', undefined, 1)).toMatchObject({ boundsReads: [], row: { p: -3.25, v: 2 } });
    expect(save(false, 'ordinary-again')).toMatchObject({ boundsReads: ['tasks', 'auditLogs'], row: { p: first + 2 } });
  } finally {
    statements.mockRestore();
    close();
  }
});
