import { expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createTestServer } from '../helpers';
import { PostgresDatabase } from '../../src/server/postgres/driver';
import { initializePostgresSchema, POSTGRES_MIGRATIONS } from '../../src/server/postgres/schema';

it('indexes pending actions by exact target and removes processed steps without deleting their history', async () => {
  const { db, close } = await createTestServer();
  try {
    const raw = (db as any).db;
    const index = db.engine === 'postgresql'
      ? raw.query("SELECT to_regclass('idx_notification_action_link')::text AS name").rows[0]
      : raw.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name = 'idx_notification_action_link'").get();
    expect(index.name).toBe('idx_notification_action_link');
    const url = '/bulletins/edition?story=';
    for (let i = 0; i < 32; i++) {
      const id = 'review-' + i;
      db.writeRow('notifications', id, { id, actionKind: 'story-review', linkUrl: url + i, isRead: false }, i, null);
    }
    db.writeRow('notifications', 'historical', { id: 'historical', linkUrl: url + 1 }, 32, null);
    db.writeRow('notifications', 'receipt', { id: 'receipt', actionKind: 'task-completed', linkUrl: url + 1 }, 33, null);
    for (let i = 0; i < 32; i++) {
      const rows = db.openActionNotices(url + i);
      expect(rows.map(r => r.id)).toEqual(['review-' + i]);
      const [row] = rows;
      db.writeRow('notifications', row.id, { ...row.d, resolvedAt: '2026-12-15T18:10:00Z' }, row.p, null);
      expect(db.openActionNotices(url + i)).toEqual([]);
      expect(db.getRow('notifications', row.id)?.d.isRead).toBe(false);
    }
  } finally { close(); }
});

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

it('reads only the requested rundown and audit target, in stable order', async () => {
  const { db, close } = await createTestServer();
  try {
    db.writeRow('bulletinStories', 'ctx-b', { id: 'ctx-b', bulletinId: 'ctx-bulletin' }, 1, null);
    db.writeRow('bulletinStories', 'ctx-a', { id: 'ctx-a', bulletinId: 'ctx-bulletin' }, 1, null);
    db.writeRow('bulletinStories', 'ctx-other', { id: 'ctx-other', bulletinId: 'other-bulletin' }, 0, null);
    db.writeRow('bulletinStories', 'ctx-old', { id: 'ctx-old', bulletinId: 'ctx-bulletin' }, 0, null);
    db.deleteRow('bulletinStories', 'ctx-old', null);
    expect(db.listBulletinStories('ctx-bulletin').map(row => row.id)).toEqual(['ctx-a', 'ctx-b']);
    for (const [id, targetEntity, targetId, order] of [
      ['audit-unrelated', 'MEDIA_DESTINATION', 'remote-other', 0],
      ['audit-other-kind', 'USER', 'remote-test', 1],
      ['audit-test-a', 'MEDIA_DESTINATION', 'remote-test', 2],
      ['audit-test-b', 'MEDIA_DESTINATION', 'remote-test', 3],
    ] as const) db.writeRow('auditLogs', id, { id, targetEntity, targetId }, order, null);
    expect(db.listAuditEntriesForTarget('MEDIA_DESTINATION', 'remote-test', 1).map(row => row.id)).toEqual(['audit-test-a']);
  } finally { close(); }
});


it.skipIf(!process.env.POSTGRES_TEST_URL)('rolls back only the 8.3.0 notification index and retains writes and 7.11.0 migration history', () => {
  const schema = 'madar_rollback_' + randomBytes(6).toString('hex');
  const db = new PostgresDatabase(process.env.POSTGRES_TEST_URL!, { schema });
  const rollback = readFileSync('scripts/rollback-notification-index.sql', 'utf8').replace(":'madar_schema'", "'" + schema + "'");
  try {
    initializePostgresSchema(db);
    const index = () => db.query("SELECT to_regclass('idx_notification_action_link')::text AS name").rows[0].name;
    const history = () => db.query('SELECT * FROM schema_migrations ORDER BY version').rows;
    const before = history();
    expect(before.map(row => row.version)).toEqual(Array.from({ length: 15 }, (_, i) => i + 1));
    const write = (id: string) => db.query("INSERT INTO entities(collection,id,data,position,rev,created_at,updated_at) VALUES ('notifications',$1,$2,5,42,'2026-12-01','2026-12-02')",
      [id, JSON.stringify({ id, actionKind: 'story-review', linkUrl: '/bulletins/edition?story=' + id })]);
    const rows = () => db.query('SELECT * FROM entities ORDER BY id').rows;
    write('before');
    const original = rows();
    expect(index()).toBe('idx_notification_action_link');
    db.exec(rollback);
    db.exec(rollback);
    expect(index()).toBeNull();
    expect(history()).toEqual(before);
    expect(rows()).toEqual(original);
    write('during');
    const both = rows();
    initializePostgresSchema(db);
    initializePostgresSchema(db);
    expect(index()).toBe('idx_notification_action_link');
    expect(history()).toEqual(before);
    expect(rows()).toEqual(both);
    db.exec('DROP INDEX idx_notification_action_link; CREATE INDEX idx_notification_action_link ON entities (rev)');
    expect(() => db.exec(rollback)).toThrow(/P8302/);
    db.exec('ROLLBACK');
    expect(index()).toBe('idx_notification_action_link');
    db.exec("INSERT INTO schema_migrations (version, applied_at) VALUES (16, 'future')");
    expect(() => db.exec(rollback)).toThrow(/P8301/);
    db.exec('ROLLBACK');
    expect(history()).toHaveLength(16);
    expect(rows()).toEqual(both);
  } finally {
    db.exec('ROLLBACK');
    db.exec('DROP SCHEMA "' + schema + '" CASCADE');
    db.close();
  }
});

it.skipIf(!process.env.POSTGRES_TEST_URL)('adds rundown and activity indexes to an existing PostgreSQL schema without rewriting work', () => {
  const schema = 'madar_upgrade_' + randomBytes(6).toString('hex');
  const db = new PostgresDatabase(process.env.POSTGRES_TEST_URL!, { schema });
  try {
    db.exec('CREATE SCHEMA "' + schema + '"');
    db.exec('CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    const indexMigration = POSTGRES_MIGRATIONS.findIndex(sql => sql.includes('CREATE INDEX idx_bulletin_story_context'));
    expect(indexMigration).toBeGreaterThan(0);
    for (let index = 0; index < indexMigration; index++) {
      db.exec(POSTGRES_MIGRATIONS[index]);
      db.query('INSERT INTO schema_migrations (version, applied_at) VALUES ($1, $2)', [index + 1, '2026-12-01']);
    }
    db.query("INSERT INTO entities(collection,id,data,position,rev,created_at,updated_at) VALUES ('bulletinStories','existing',$1,5,42,'2026-12-01','2026-12-02')",
      [JSON.stringify({ id: 'existing', bulletinId: 'rehearsal', slug: 'فقرة محفوظة' })]);
    const readExisting = () => db.query("SELECT data, rev, position, updated_at FROM entities WHERE id = 'existing'").rows[0];
    const before = readExisting();
    expect(before).toBeDefined();
    expect(db.query("SELECT to_regclass('idx_bulletin_story_context') AS existing").rows[0]).toEqual({ existing: null });
    initializePostgresSchema(db);
    expect(readExisting()).toEqual(before);
    expect(db.query("SELECT to_regclass('idx_notification_action_link')::text AS name").rows[0]).toEqual({ name: 'idx_notification_action_link' });
    expect(db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname IN ('idx_bulletin_story_context', 'idx_audit_target_activity') ORDER BY indexname", [schema]).rows)
      .toEqual([{ indexname: 'idx_audit_target_activity' }, { indexname: 'idx_bulletin_story_context' }]);
  } finally {
    db.exec('DROP SCHEMA "' + schema + '" CASCADE');
    db.close();
  }
});
