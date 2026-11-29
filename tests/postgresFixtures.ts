import type { PostgresDatabase } from '../src/server/postgres/driver';
import { POSTGRES_MIGRATIONS } from '../src/server/postgres/schema';

/** Build a genuine earlier schema instead of trying to reverse a modern JSONB schema. */
export function createLegacyPostgresSchema(db: PostgresDatabase, version: number) {
  if (!Number.isInteger(version) || version < 1 || version >= POSTGRES_MIGRATIONS.length) throw new Error('Invalid legacy fixture version');
  db.transaction(() => {
    db.exec(`CREATE SCHEMA "${db.schema}"`);
    db.exec('CREATE TABLE schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)');
    for (let index = 0; index < version; index++) {
      db.exec(POSTGRES_MIGRATIONS[index]);
      db.query('INSERT INTO schema_migrations(version,applied_at) VALUES($1,$2)', [index + 1, '2026-01-01']);
    }
  })();
}
