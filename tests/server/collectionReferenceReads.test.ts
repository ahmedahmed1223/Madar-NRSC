import { expect, it, vi } from 'vitest';
import { buildAuthContext, type AuthContext } from '../../src/server/auth';
import { SyncService } from '../../src/server/sync';
import { createTestServer } from '../helpers';

it('reads up to 200 exact references in one batch and preserves order, owner scope and redaction', async () => {
  const { db, dir, close } = await createTestServer();
  try {
    const sync = new SyncService(db, dir);
    const admin = buildAuthContext(db, db.getRow('users', db.findUserIdByEmail('admin@akhbar.tv')!)!.d, 'admin');
    const limited: AuthContext = {
      ...buildAuthContext(db, db.getRow('users', db.findUserIdByEmail('reporter@akhbar.tv')!)!.d, 'reporter'),
      can: permission => permission === 'media.view',
      moduleAllowed: (_, station) => station !== 'hidden',
      moduleHasStationLimits: module => module === 'media',
    };
    const ids = Array.from({ length: 201 }, (_, i) => 'ref-media-' + i);
    const ownerId = 'fixture-owner';
    db.transaction(() => {
      db.writeRow('users', ownerId, { id: ownerId, stationId: 'visible' }, -1, null);
      ids.forEach((id, i) => db.writeRow('media', id, { id, ownerId, title: id }, i, null));
      db.writeRow('media', 'hidden', { id: 'hidden', stationId: 'hidden' }, -2, null);
      db.writeRow('media', 'removed', { id: 'removed' }, -3, null);
      db.deleteRow('media', 'removed', null);
      db.writeRow('news', 'private', { id: 'private', title: 'hidden' }, -1, null);
      db.writeRow('media', 'field-upl-test', {
        id: 'field-upl-test', relatedEntityId: 'private', relatedEntityType: 'NEWS',
      }, -4, null);
    });
    const reversed = [...ids].reverse();
    const expected = reversed.slice(0, 200);
    const singles = vi.spyOn(db, 'getRow');
    const batches = vi.spyOn(db, 'entityRowsFor');
    const scans = vi.spyOn(db, 'listCollection');
    const result = sync.collectionReferences(limited, 'media', [expected[0], 'invalid id', ...reversed]);
    expect(result?.map(row => row.id)).toEqual(expected);
    expect(batches.mock.calls).toEqual([['media', expected]]);
    expect(singles.mock.calls.filter(([collection]) => collection === 'media')).toHaveLength(0);
    expect(singles.mock.calls.filter(([collection]) => collection === 'users')).toHaveLength(1);
    expect(scans.mock.calls.filter(([collection]) => collection === 'media')).toHaveLength(0);

    const mixed = ['hidden', 'missing', 'removed', 'field-upl-test', ids[1], 'hidden'];
    const projected = sync.collectionReferences(limited, 'media', mixed)!;
    expect(projected.map(row => row.id)).toEqual(['field-upl-test', ids[1]]);
    expect(projected[0].d).not.toHaveProperty('relatedEntityId');
    const unrestricted = sync.collectionReferences(admin, 'media', mixed)!;
    expect(unrestricted.map(row => row.id)).toEqual(['hidden', 'field-upl-test', ids[1]]);
    expect(unrestricted[1].d.relatedEntityId).toBe('private');
    db.writeRow('users', ownerId, { id: ownerId, stationId: 'hidden' }, -1, null);
    expect(sync.collectionReferences(limited, 'media', [ids[1]])).toEqual([]);
    expect(sync.collectionReferences(limited, 'media', [])).toEqual([]);
    expect(sync.collectionReferences(limited, 'news', ['private'])).toBeNull();
  } finally { vi.restoreAllMocks(); close(); }
});

it('resolves a shared bulletin parent a constant number of times per page, context and reference request', async () => {
  const { db, dir, close } = await createTestServer();
  try {
    const sync = new SyncService(db, dir);
    const viewer: AuthContext = {
      ...buildAuthContext(db, db.getRow('users', db.findUserIdByEmail('admin@akhbar.tv')!)!.d, 'viewer'),
      moduleAllowed: (_, station) => station !== 'hidden',
      moduleHasStationLimits: module => module === 'bulletins',
    };
    const bulletinId = 'refs-bulletin';
    const ids = Array.from({ length: 32 }, (_, i) => 'refs-story-' + i);
    db.transaction(() => {
      db.writeRow('bulletins', bulletinId, { id: bulletinId, stationId: 'visible' }, -1, null);
      ids.forEach((id, i) => db.writeRow('bulletinStories', id, { id, bulletinId, title: id }, -1_000_000 + i, null));
    });
    const singles = vi.spyOn(db, 'getRow');
    const parentReads = () => singles.mock.calls.filter(([c, id]) => c === 'bulletins' && id === bulletinId).length;
    expect(sync.collectionContext(viewer, 'bulletins', bulletinId)?.rows.map(row => row.id)).toEqual(ids);
    expect(parentReads()).toBeLessThanOrEqual(2);
    singles.mockClear();
    expect(sync.collectionPage(viewer, 'bulletinStories', null, ids.length)?.rows.map(row => row.id)).toEqual(ids);
    expect(parentReads()).toBe(1);
    singles.mockClear();
    expect(sync.collectionReferences(viewer, 'bulletinStories', ids)?.map(row => row.id)).toEqual(ids);
    expect(parentReads()).toBe(1);
    db.writeRow('bulletins', bulletinId, { id: bulletinId, stationId: 'hidden' }, -1, null);
    expect(sync.collectionContext(viewer, 'bulletins', bulletinId)).toBeNull();
    expect(sync.collectionReferences(viewer, 'bulletinStories', ids)).toEqual([]);
  } finally { vi.restoreAllMocks(); close(); }
});
