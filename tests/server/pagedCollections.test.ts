import { expect, it } from 'vitest';
import { createTestServer, loginAgent } from '../helpers';

const headers = { 'X-NRCS-Client': 'web' };
const collections = ['productionCards', 'requests', 'media', 'bulletins', 'bulletinStories', 'bookings', 'diary'] as const;

it('pages, searches, and retains referenced newsroom records across the expanded collections', async () => {
  const server = await createTestServer();
  try {
    const bulletinId = 'page-bulletin-parent';
    server.db.writeRow('bulletins', bulletinId, { id: bulletinId, title: 'نشرة مرجعية', date: '2026-11-29', startTime: '20:00', kind: 'MAIN', status: 'PLANNING', anchors: [] }, -1000, null);
    for (const collection of collections) {
      const bounds = server.db.positionBounds(collection);
      server.db.transaction(() => {
        for (let index = 0; index < 125; index += 1) {
          const id = `wave21-${collection}-${String(index).padStart(3, '0')}`;
          const base = { id, title: `wave21 needle ${collection} ${index}`, description: `record ${index}`, status: 'OPEN' };
          const data = collection === 'productionCards'
            ? { ...base, brief: 'paged assignment', ownerId: 'usr-2', steps: [] }
            : collection === 'requests'
              ? { ...base, type: 'GRAPHICS', details: 'paged request', departmentId: 'news', requesterId: 'usr-2', createdAt: '2026-11-01T00:00:00.000Z' }
              : collection === 'bulletins'
              ? { ...base, date: '2026-11-29', startTime: '20:00', kind: 'MAIN', anchors: [] }
              : collection === 'media'
                ? { ...base, fileName: `${index}.pdf`, mediaType: 'DOCUMENT', ownerId: 'usr-2' }
                : collection === 'bulletinStories'
                  ? { ...base, bulletinId, body: '<p>paged story</p>', status: 'READY', type: 'PKG' }
                  : collection === 'bookings'
                    ? { ...base, resourceId: 'missing-resource', start: '2026-11-29T10:00:00Z', end: '2026-11-29T11:00:00Z' }
                    : { ...base, date: '2026-11-29', location: 'اختبار' };
          server.db.writeRow(collection, id, data, bounds.min - index - 1, null);
        }
      });
    }
    const agent = await loginAgent(server.app, 'admin@akhbar.tv');
    const bootstrap = await agent.get('/api/v1/data');
    expect(bootstrap.status).toBe(200);
    for (const collection of collections) {
      expect(bootstrap.body.collections[collection]).toHaveLength(100);
      expect(bootstrap.body.windows[collection].hasMore).toBe(true);
      const { cursor } = bootstrap.body.windows[collection];
      const page = await agent.get(`/api/v1/data/collections/${collection}?cursor=${encodeURIComponent(cursor)}&limit=200`);
      expect(page.status).toBe(200);
      expect(page.body.rows.length).toBeGreaterThanOrEqual(collection === 'bulletins' ? 26 : 25);
      expect(page.body.rows.length).toBeLessThanOrEqual(200);
      const pagedIds = [...bootstrap.body.collections[collection], ...page.body.rows].map((row: any) => row.id);
      expect(new Set(pagedIds).size).toBe(pagedIds.length);
      const insertedIds = Array.from({ length: 125 }, (_, index) => `wave21-${collection}-${String(index).padStart(3, '0')}`);
      if (collection === 'bulletins') insertedIds.push(bulletinId);
      expect(pagedIds).toEqual(expect.arrayContaining(insertedIds));
      const firstSearch = await agent.get(`/api/v1/data/collections/${collection}?query=wave21%20needle&limit=100`);
      expect(firstSearch.status).toBe(200);
      expect(firstSearch.body.rows).toHaveLength(100);
      expect(firstSearch.body.hasMore).toBe(true);
      const secondSearch = await agent.get(`/api/v1/data/collections/${collection}?query=wave21%20needle&cursor=${encodeURIComponent(firstSearch.body.cursor)}&limit=100`);
      expect(secondSearch.status).toBe(200);
      expect(secondSearch.body.rows).toHaveLength(25);
      expect(new Set([...firstSearch.body.rows, ...secondSearch.body.rows].map((row: any) => row.id)).size).toBe(125);
    }

    const context = await agent.post('/api/v1/data/context').set(headers).send({ collection: 'bulletins', id: bulletinId });
    expect(context.status).toBe(200);
    expect(context.body.parent.id).toBe(bulletinId);
    expect(context.body.rows).toHaveLength(125);
    const target = await agent.post('/api/v1/data/references').set(headers).send({ collection: 'media', ids: ['wave21-media-124', 'private-unreadable'] });
    expect(target.status).toBe(200);
    expect(target.body.rows.map((row: any) => row.id)).toEqual(['wave21-media-124']);
  } finally { server.close(); }
});

it('retains only linked media when the library module is disabled', async () => {
  const server = await createTestServer();
  try {
    const settings = server.db.getRow('settings', 'singleton')!;
    server.db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: { ...(settings.d.moduleAccess || {}), media: { mode: 'disabled' } } }, settings.p, null);
    server.db.writeRow('news', 'linked-news-for-page', { id: 'linked-news-for-page', title: 'خبر مرئي', status: 'PUBLISHED', mediaIds: ['linked-media-for-page'] }, -100, null);
    server.db.writeRow('media', 'linked-media-for-page', { id: 'linked-media-for-page', title: 'مادة مرتبطة', fileName: 'linked.pdf', mediaType: 'DOCUMENT' }, -100, null);
    server.db.writeRow('media', 'unlinked-media-for-page', { id: 'unlinked-media-for-page', title: 'مادة غير مرتبطة', fileName: 'private.pdf', mediaType: 'DOCUMENT' }, -99, null);
    const agent = await loginAgent(server.app, 'admin@akhbar.tv');
    const bootstrap = await agent.get('/api/v1/data');
    expect(bootstrap.body.collections.media.map((row: any) => row.id)).toContain('linked-media-for-page');
    expect(bootstrap.body.collections.media.map((row: any) => row.id)).not.toContain('unlinked-media-for-page');
    const page = await agent.get('/api/v1/data/collections/media?query=مادة');
    expect(page.status).toBe(200);
    expect(page.body.rows.map((row: any) => row.id)).toContain('linked-media-for-page');
    expect(page.body.rows.map((row: any) => row.id)).not.toContain('unlinked-media-for-page');
  } finally { server.close(); }
});

it('retains linked media when the library is hidden only within the attachment station policy', async () => {
  const fixture = await createTestServer();
  try {
    const { db } = fixture;
    const settings = db.getRow('settings', 'singleton')!;
    db.writeRow('settings', 'singleton', { ...settings.d, moduleAccess: { media: {
      mode: 'disabled', scopes: [{ stationId: 'restricted-station', mode: 'disabled' }],
    } } }, settings.p, null);
    for (const [id, stationId] of [['accessible-media', 'permitted-station'], ['blocked-media', 'restricted-station']]) {
      db.writeRow('media', id, { id, stationId, title: id, mediaType: 'DOCUMENT' }, -100, null);
    }
    db.writeRow('news', 'station-linked-news', {
      id: 'station-linked-news', title: 'مرفقات خبر', status: 'PUBLISHED', mediaIds: ['accessible-media', 'blocked-media'],
    }, -100, null);
    const admin = await loginAgent(fixture.app, 'admin@akhbar.tv');
    const response = await admin.get('/api/v1/data').expect(200);
    const media = response.body.collections.media.map((row: { id: string }) => row.id);
    expect(media).toContain('accessible-media');
    expect(media).not.toContain('blocked-media');
  } finally { fixture.close(); }
});
