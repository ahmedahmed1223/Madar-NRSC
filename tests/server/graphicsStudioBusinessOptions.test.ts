import { expect, it, vi } from 'vitest';
import type { AuthContext } from '../../src/server/auth';
import type { NewsroomDatabase } from '../../src/server/db';
import { SyncService } from '../../src/server/sync';

it.each([true, false])('passes the server-owned Studio flag %s to a queued PostgreSQL story write', async enabled => {
  const dispatchBusiness = vi.fn(async () => ({ result: { ok: false, code: 'INVALID' }, revision: 1, collections: [] }));
  const db = { engine: 'postgresql', dispatchBusiness } as unknown as NewsroomDatabase;
  const sync = new SyncService(db, '/tmp', 0, undefined, false, false, enabled);
  const actor = { user: { id: 'demo-writer' }, sessionId: 'sample-session' } as AuthContext;
  await sync.runBusiness(actor, { kind: 'sync', input: { op: { c: 'bulletinStories', id: 'sample-story', op: 'upsert', baseV: 1,
    d: { approvedOgraf: { candidateId: 'sample', revision: 1 }, graphicsStudioDrafts: !enabled } } } });
  expect(dispatchBusiness).toHaveBeenCalledOnce();
  expect(dispatchBusiness.mock.calls[0]).toEqual([expect.objectContaining({ graphicsStudioDrafts: enabled })]);
});
