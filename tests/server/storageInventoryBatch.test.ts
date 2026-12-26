import { expect, it, vi } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';
import { MEDIA_FILE_URL_PREFIX } from '../../src/server/uploads';

const H = { 'X-NRCS-Client': 'web' };

it('checks 250 inventory items in one media reference query and one upload query, preserving the individual ACL', async () => {
  const fixture = await createTestServer({ STORAGE_SYNC_SECONDS: '0' });
  const { db, app } = fixture;
  try {
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', settings.id, { ...settings.d,
      stations: [{ id: 'gaza', name: 'غزة', isMain: true }, { id: 'beirut', name: 'بيروت', linkedIds: [] }],
      moduleAccess: { media: { mode: 'everyone', scopes: [{ stationId: 'beirut', mode: 'disabled' }] } },
    }, settings.p, null);
    const employee = db.listCollection('users').find(row => row.d.email === 'editor@akhbar.tv')!;
    db.writeRow('users', employee.id, { ...employee.d, stationId: 'gaza', customPermissions: ['media.view'] }, employee.p, null);
    const editor = await loginAgent(app, employee.d.email);
    const ids = Array.from({ length: 250 }, (_, i) => 'inventory-' + i);
    const url = (i: number) => MEDIA_FILE_URL_PREFIX + ids[i];
    db.transaction(() => {
      ids.forEach((id, i) => {
        db.insertUpload({ id, storedName: id + '.jpg', originalName: id + '.jpg', sizeBytes: 20,
          mimeType: 'image/jpeg', createdAt: new Date().toISOString(), uploadedBy: i === 6 ? 'usr-1' : employee.id,
          scope: i === 5 ? 'chat' : i === 6 || i === 7 ? 'legacy' : 'media' });
        if (i < 10) db.queueCopy(id, 'dropbox', 'DONE', '/' + id);
      });
      const add = (id: string, data: object) => db.writeRow('media', id, { id, mediaType: 'IMAGE', stationId: 'gaza', ...data }, 0, null);
      add('other-station', { url: url(0) + '?download=1', fileUrl: url(1) + '#cover', stationId: 'beirut' });
      add('trashed', { fileUrl: url(2) + '?download=1#frame', deletedAt: '2026-12-24T12:00:00Z' });
      add('private-message', { url: url(2), privateMessageMedia: { messageId: 'private' } });
      add('removed', { url: url(3) });
      db.deleteRow('media', 'removed', employee.id);
      add('mixed-denied', { url: url(4), stationId: 'beirut' });
      add('mixed-allowed', { fileUrl: url(4) });
      add('unrelated', { url: url(8) + '-extra', description: url(9), stationId: 'beirut' });
    });
    const denied = new Set([0, 1, 2, 3, 5, 6]);
    for (let i = 0; i < 10; i++) {
      await editor.get('/api/v1/storage/locations/' + ids[i]).expect(denied.has(i) ? 404 : 200);
    }
    const inventory = (withLocations: boolean) => editor.post('/api/v1/storage/copies').set(H)
      .send({ ids: [...ids, ids[0], 'missing-id', '../bad'], inventory: withLocations }).expect(200);
    const basic = await inventory(false);
    expect(Object.keys(basic.body.data).sort()).toEqual([4, 7, 8, 9].map(i => ids[i]));
    expect(basic.body.locations).toBeUndefined();
    const prepared = vi.spyOn(db['db'], 'prepare');
    try {
      const response = await inventory(true);
      const allowed = ids.filter((_, i) => !denied.has(i));
      expect(Object.keys(response.body.locations)).toEqual(allowed);
      expect(Object.keys(response.body.data)).toEqual(allowed);
      const sql = prepared.mock.calls.map(([statement]) => statement);
      expect({
        references: sql.filter(text => /FROM entities\b.*collection = 'media'/is.test(text)).length,
        uploads: sql.filter(text => /FROM uploads\b/i.test(text)).length,
      }).toEqual({ references: 1, uploads: 1 });
    } finally {
      prepared.mockRestore();
    }
    // Refresh the same session after the last readable reference is trashed.
    const active = db.getRow('media', 'mixed-allowed')!;
    db.writeRow('media', active.id, { ...active.d, deletedAt: new Date().toISOString() }, active.p, null);
    const after = await inventory(true);
    expect(after.body.data).not.toHaveProperty(ids[4]);
    expect(after.body.locations).not.toHaveProperty(ids[4]);
    await editor.get('/api/v1/storage/locations/' + ids[4]).expect(404);
  } finally {
    await fixture.close();
  }
});
