import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { createTestServer } from '../helpers';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { initializePostgresSchema } from '../../src/server/postgres/schema';

it('derives one deletion marker for trash, restores and tombstones without losing payloads', async () => {
  const server = await createTestServer();
  try {
    const raw = (server.db as any).db;
    server.db.writeRow('tasks', 'marker', { id: 'marker', title: 'Preserved', deletedAt: '2026-11-01T12:00:00Z' }, 3, null);
    expect(raw.prepare("SELECT deleted_at FROM entities WHERE id = 'marker'").get()).toEqual({ deleted_at: '2026-11-01T12:00:00Z' });
    server.db.writeRow('tasks', 'marker', { id: 'marker', title: 'Preserved' }, 3, null);
    expect(raw.prepare("SELECT deleted_at FROM entities WHERE id = 'marker'").get()).toEqual({ deleted_at: null });
    server.db.deleteRow('tasks', 'marker', null);
    expect(raw.prepare("SELECT deleted_at = updated_at AS consistent FROM entities WHERE id = 'marker'").get()).toEqual({ consistent: server.db.engine === 'postgresql' ? true : 1 });
    expect(server.db.listTrashPageAfter(['tasks'], null, 100).some(item => item.row.id === 'marker')).toBe(false);
  } finally { server.close(); }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('stores native JSONB with reversible text reads, boolean predicates and generated deletion markers', () => {
  const schema = 'madar_jsonb_' + randomBytes(6).toString('hex');
  const db = new PostgresDatabase(process.env.POSTGRES_TEST_URL!, { schema });
  try {
    initializePostgresSchema(db);
    db.query(`INSERT INTO entities(collection,id,data,rev,created_at,updated_at) VALUES ('tasks','jsonb',$1,1,'2026-01-01','2026-01-01')`, [JSON.stringify({ id: 'jsonb', title: 'العربية', completed: false, deletedAt: '2026-01-01' })]);
    const row = db.query<{ data: string; native: string; deleted_at: string }>("SELECT data, pg_typeof(data)::text AS native, deleted_at FROM entities WHERE id = 'jsonb'").rows[0];
    expect(row.native).toBe('jsonb');
    expect(JSON.parse(row.data)).toMatchObject({ title: 'العربية', completed: false });
    expect(row.deleted_at).toBe('2026-01-01');
    expect(db.prepare("SELECT id FROM entities WHERE json_extract(data, '$.completed') = 0").all()).toEqual([{ id: 'jsonb' }]);
  } finally { db.exec(`DROP SCHEMA "${schema}" CASCADE`); db.close(); }
});
