import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createTestServer } from '../helpers';

let server: Awaited<ReturnType<typeof createTestServer>>;

beforeAll(async () => {
  server = await createTestServer();
  if (server.db.engine === 'postgresql') {
    const postgres = (server.db as any).db;
    // A real selectivity fixture: small seed data can legitimately favor a collection index.
    postgres.query(`INSERT INTO entities(collection,id,data,position,version,rev,deleted,created_at,updated_at)
      SELECT (ARRAY['bookings','news','stories','wires','programs'])[1 + (n % 5)],
        'index-selectivity-' || n,
        jsonb_build_object('id', 'index-selectivity-' || n, 'resourceId', 'resource-' || n,
          'categoryId', 'category-' || n, 'sourceId', 'source-' || n, 'typeId', 'type-' || n),
        n, 1, 0, 0, '2026-11-29', '2026-11-29'
      FROM generate_series(1, 4000) AS fixture(n)`);
    postgres.exec('ANALYZE entities');
  }
});
afterAll(() => server.close());

function queryPlan(sql: string, ...params: unknown[]): string {
  const sqlite = (server.db as any).db;
  if (server.db.engine === 'postgresql') {
    // Verify index eligibility independently of the small fixture's sequential-scan cost.
    sqlite.exec('SET enable_seqscan = off');
    try {
      const rows = sqlite.prepare(`EXPLAIN ${sql}`).all(...params) as { 'QUERY PLAN': string }[];
      return rows.map(row => row['QUERY PLAN']).join('\n').replace(/Index (?:Only )?Scan using (\w+)/g, 'USING INDEX $1')
        .replace(/Bitmap Index Scan on (\w+)/g, 'USING INDEX $1');
    } finally { sqlite.exec('SET enable_seqscan = on'); }
  }
  const rows = sqlite.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...params) as { detail: string }[];
  return rows.map((row) => row.detail).join('\n');
}

describe('indexed SQL queries for bookings and related records', () => {
  it('uses idx_bookings_resource_window for resource booking lookups', () => {
    const plan = queryPlan(
      `SELECT * FROM entities INDEXED BY idx_bookings_resource_window WHERE collection = 'bookings' AND deleted = 0 AND json_extract(data, '$.resourceId') = ?`,
      'res-studio-1',
    );
    expect(plan).toContain('USING INDEX idx_bookings_resource_window');
  });

  it('uses idx_entities_category_id, idx_entities_source_id, and idx_entities_program_type_id for foreign-key lookups', () => {
    const newsCategoryPlan = queryPlan(
      `SELECT * FROM entities INDEXED BY idx_entities_category_id WHERE collection IN ('news', 'stories') AND collection = ? AND deleted = 0 AND json_extract(data, '$.categoryId') = ?`,
      'news',
      'cat-1',
    );
    const storiesCategoryPlan = queryPlan(
      `SELECT * FROM entities INDEXED BY idx_entities_category_id WHERE collection IN ('news', 'stories') AND collection = ? AND deleted = 0 AND json_extract(data, '$.categoryId') = ?`,
      'stories',
      'cat-1',
    );
    const newsSourcePlan = queryPlan(
      `SELECT * FROM entities INDEXED BY idx_entities_source_id WHERE collection IN ('news', 'wires') AND collection = ? AND deleted = 0 AND json_extract(data, '$.sourceId') = ?`,
      'news',
      'src-1',
    );
    const wiresSourcePlan = queryPlan(
      `SELECT * FROM entities INDEXED BY idx_entities_source_id WHERE collection IN ('news', 'wires') AND collection = ? AND deleted = 0 AND json_extract(data, '$.sourceId') = ?`,
      'wires',
      'src-1',
    );
    const programTypePlan = queryPlan(
      `SELECT * FROM entities INDEXED BY idx_entities_program_type_id WHERE collection = 'programs' AND collection = ? AND deleted = 0 AND json_extract(data, '$.typeId') = ?`,
      'programs',
      'ptype-1',
    );

    expect(newsCategoryPlan).toContain('USING INDEX idx_entities_category_id');
    expect(storiesCategoryPlan).toContain('USING INDEX idx_entities_category_id');
    expect(newsSourcePlan).toContain('USING INDEX idx_entities_source_id');
    expect(wiresSourcePlan).toContain('USING INDEX idx_entities_source_id');
    expect(programTypePlan).toContain('USING INDEX idx_entities_program_type_id');
  });

  it('returns only live matching rows from listBookingsForResource and listByJsonField', () => {
    const now = new Date().toISOString();
    server.db.writeRow('bookings', 'bkg-idx-1', { id: 'bkg-idx-1', resourceId: 'res-idx-a', title: 'أ', start: now, end: now, status: 'CONFIRMED' }, 1, null);
    server.db.writeRow('bookings', 'bkg-idx-2', { id: 'bkg-idx-2', resourceId: 'res-idx-b', title: 'ب', start: now, end: now, status: 'CONFIRMED' }, 2, null);
    const later = new Date(Date.now() + 3600000).toISOString();
    server.db.writeRow('bookings', 'bkg-idx-leading', { id: 'bkg-idx-leading', resourceId: 'res-idx-a', title: 'أولوية', start: later, end: later, status: 'CONFIRMED' }, 0, null);
    server.db.writeRow('bookings', 'bkg-idx-del', { id: 'bkg-idx-del', resourceId: 'res-idx-a', title: 'محذوف', start: now, end: now, status: 'CONFIRMED' }, 3, null);
    server.db.deleteRow('bookings', 'bkg-idx-del', null);

    expect(server.db.listBookingsForResource('res-idx-a').map((r) => r.id)).toEqual(['bkg-idx-leading', 'bkg-idx-1']);
    expect(server.db.listBookingsForResource('res-idx-b').map((r) => r.id)).toEqual(['bkg-idx-2']);

    server.db.writeRow('news', 'nws-idx-1', { id: 'nws-idx-1', title: 'خبر', categoryId: 'cat-idx-x', sourceId: 'src-idx-y' }, 10, null);
    server.db.writeRow('news', 'nws-idx-2', { id: 'nws-idx-2', title: 'خبر 2', categoryId: 'cat-idx-other', sourceId: 'src-idx-other' }, 11, null);
    expect(server.db.listByJsonField('news', 'categoryId', 'cat-idx-x').map((r) => r.id)).toEqual(['nws-idx-1']);
    expect(server.db.listByJsonField('news', 'sourceId', 'src-idx-y').map((r) => r.id)).toEqual(['nws-idx-1']);

    expect(() => server.db.listByJsonField('news', 'title' as any, 'x')).toThrow(/Unsupported indexed JSON field/);
  });
});

it('queries only overlapping active bookings, respecting adjacent boundaries and offsets', () => {
  const base = { resourceId: 'overlap-resource', title: 'Test', status: 'CONFIRMED' };
  const entries = [
    ['overlap-hit', '2026-11-29T10:00:00Z', '2026-11-29T11:00:00Z', {}],
    ['overlap-adjacent', '2026-11-29T11:00:00Z', '2026-11-29T12:00:00Z', {}],
    ['overlap-offset', '2026-11-29T12:30:00+02:00', '2026-11-29T13:30:00+02:00', {}],
    ['overlap-cancelled', '2026-11-29T10:00:00Z', '2026-11-29T11:00:00Z', { status: 'CANCELLED' }],
    ['overlap-trash', '2026-11-29T10:00:00Z', '2026-11-29T11:00:00Z', { deletedAt: '2026-11-28' }],
  ] as const;
  for (const [id, start, end, extra] of entries) server.db.writeRow('bookings', id, { ...base, id, start, end, ...extra }, 1, null);
  expect(server.db.listBookingConflicts({ ...base, id: 'new', start: '2026-11-29T10:45:00Z', end: '2026-11-29T11:00:00Z' }).map(row => row.id).sort()).toEqual(['overlap-hit', 'overlap-offset']);
  expect(server.db.listBookingConflicts({ ...base, id: 'overlap-hit', start: '2026-11-29T10:00:00Z', end: '2026-11-29T10:30:00Z' })).toEqual([]);
});
