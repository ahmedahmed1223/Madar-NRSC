import { createLegacyPostgresSchema } from '../postgresFixtures';
import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';

describe('PostgreSQL statement bindings', () => {
  it('binds only SQL placeholders and reuses named parameter positions', async () => {
    const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
    const sql = `SELECT '@unused ?', "@identifier", $$@dollar ?$$, @id, @id
      FROM entities -- @comment ?
      WHERE collection = @collection`;
    const statement = compilePostgresStatement(sql);
    expect(statement.text).toBe(`SELECT '@unused ?', "@identifier", $$@dollar ?$$, $1, $1
      FROM entities -- @comment ?
      WHERE collection = $2`);
    expect(statement.bind([{ collection: 'news', id: 'خبر', ignored: 4 }])).toEqual(['خبر', 'news']);
  });

  it('rejects missing parameters and preserves explicit null values', async () => {
    const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
    expect(compilePostgresStatement('SELECT ?, ?').bind([null, 0])).toEqual([null, 0]);
    expect(() => compilePostgresStatement('SELECT @id').bind([{}])).toThrow(/missing/i);
    expect(() => compilePostgresStatement('SELECT ?').bind(['one', 'two'])).toThrow(/expected 1/i);
  });

  it('ports scalar JSON paths and predicates with SQLite integer booleans', async () => {
    const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
    const statement = compilePostgresStatement(`SELECT json_extract(n.data, '$.title') AS storyTitle
      FROM entities n WHERE COALESCE(json_extract(n.data, '$.isActive'), 1) = 1 AND n.id = ?`);
    expect(statement.text).toContain(`(n.data::json ->> 'title') AS "storyTitle"`);
    expect(statement.text).toContain(`COALESCE(madar_json_flag(n.data, 'isActive'), 1) = 1`);
    expect(statement.text).toContain('n.id = $1');
  });

  it('retains the text revision representation while incrementing a bigint', async () => {
    const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
    expect(compilePostgresStatement(`UPDATE meta SET value = CAST(value AS INTEGER) + 1 WHERE key = 'rev' RETURNING value`).text)
      .toBe(`UPDATE meta SET value = (CAST(value AS BIGINT) + 1)::text WHERE key = 'rev' RETURNING value`);
  });

  it('continues using case-insensitive credential lookups', async () => {
    const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
    expect(compilePostgresStatement('SELECT * FROM user_credentials WHERE email = ?').text)
      .toBe('SELECT * FROM user_credentials WHERE lower(email) = lower($1)');
  });

  it('compiles indexed booking and foreign-key json_extract queries to matching PostgreSQL expressions', async () => {
    const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
    expect(compilePostgresStatement(`SELECT * FROM entities INDEXED BY idx_bookings_resource_window WHERE collection = 'bookings' AND deleted = 0 AND json_extract(data, '$.resourceId') = ?`).text)
      .toBe(`SELECT * FROM entities WHERE collection = 'bookings' AND deleted = 0 AND (data::json ->> 'resourceId') = $1`);
    expect(compilePostgresStatement(`SELECT * FROM entities INDEXED BY idx_entities_category_id WHERE collection IN ('news', 'stories') AND collection = ? AND deleted = 0 AND json_extract(data, '$.categoryId') = ?`).text)
      .toBe(`SELECT * FROM entities WHERE collection IN ('news', 'stories') AND collection = $1 AND deleted = 0 AND (data::json ->> 'categoryId') = $2`);
    expect(compilePostgresStatement(`SELECT * FROM entities INDEXED BY idx_entities_source_id WHERE collection IN ('news', 'wires') AND collection = ? AND deleted = 0 AND json_extract(data, '$.sourceId') = ?`).text)
      .toBe(`SELECT * FROM entities WHERE collection IN ('news', 'wires') AND collection = $1 AND deleted = 0 AND (data::json ->> 'sourceId') = $2`);
    expect(compilePostgresStatement(`SELECT * FROM entities INDEXED BY idx_entities_program_type_id WHERE collection = 'programs' AND collection = ? AND deleted = 0 AND json_extract(data, '$.typeId') = ?`).text)
      .toBe(`SELECT * FROM entities WHERE collection = 'programs' AND collection = $1 AND deleted = 0 AND (data::json ->> 'typeId') = $2`);
  });
});

describe('PostgreSQL worker startup', () => {
  it('bounds an unreachable connection and keeps the connection string private', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    let failure: unknown;
    const started = Date.now();
    try {
      new PostgresDatabase('postgresql://demo-user:private-test-password@127.0.0.1:1/isolated', { timeoutMs: 1_000 });
    } catch (error) {
      failure = error;
    }
    expect(['CONNECT_FAILED', 'WORKER_TIMEOUT']).toContain((failure as { code?: string })?.code);
    expect(String(failure)).not.toContain('private-test-password');
    expect(Date.now() - started).toBeLessThan(2_500);
  });
});

it('the PostgreSQL version covers both independent migration additions', async () => {
  const { POSTGRES_SCHEMA_VERSION, POSTGRES_MIGRATIONS } = await import('../../src/server/postgres/schema');
  expect(POSTGRES_SCHEMA_VERSION).toBe(POSTGRES_MIGRATIONS.length);
  expect(POSTGRES_MIGRATIONS[11]).toContain('CREATE TABLE task_blocked_ledger');
  expect(POSTGRES_MIGRATIONS[12]).toContain('CREATE TABLE push_digest_queue');
});

const testUrl = process.env.POSTGRES_TEST_URL;
describe.skipIf(!testUrl)('PostgreSQL wire integration', () => {
  it('creates authoritative tables and recovers the outer transaction after a savepoint error', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const { initializePostgresSchema, POSTGRES_SCHEMA_VERSION } = await import('../../src/server/postgres/schema');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    try {
      createLegacyPostgresSchema(db, 1);
      db.exec(`
        INSERT INTO meta(key, value) VALUES ('migration-check', 'preserve');
        INSERT INTO uploads(id, stored_name, original_name, mime_type, size_bytes, uploaded_by, created_at)
          VALUES ('old-upload', 'stored.mp4', 'original.mp4', 'video/mp4', 20, 'test', '2026-01-01');
        INSERT INTO entities(collection, id, data, rev, created_at, updated_at)
          VALUES ('workLogEntries', 'old-work', '{"departmentId":"editorial","templateId":"legacy-form","values":{"note":"بيان محفوظ"}}',
            1, '2026-01-01', '2026-01-01');
      `);
      initializePostgresSchema(db);
      expect(db.query('SELECT version FROM schema_migrations ORDER BY version').rows)
        .toEqual(Array.from({ length: POSTGRES_SCHEMA_VERSION }, (_, index) => ({ version: index + 1 })));
      expect(db.query("SELECT value FROM meta WHERE key = 'migration-check'").rows).toEqual([{ value: 'preserve' }]);
      expect(db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = $1 AND indexname IN (
        'idx_news_scheduled', 'idx_bookings_resource_window', 'idx_entities_category_id',
        'idx_entities_source_id', 'idx_entities_program_type_id'
      )`, [schema]).rows).toHaveLength(5);
      expect(db.query('SELECT id, remote_primary FROM uploads').rows).toEqual([{ id: 'old-upload', remote_primary: 0 }]);
      const tables = db.query<{ tablename: string }>(
        'SELECT tablename FROM pg_catalog.pg_tables WHERE schemaname = $1 ORDER BY tablename', [schema],
      ).rows.map(row => row.tablename);
      expect([...tables].sort()).toEqual([
        'ai_usage_attempt_facts', 'ai_usage_request_scopes', 'entities', 'entity_history', 'meta', 'news_archive_index',
        'push_digest_queue', 'push_subscriptions', 'schema_migrations',
        'sessions', 'share_fetches', 'share_index', 'task_blocked_ledger', 'upload_copies', 'uploads', 'user_credentials',
        'work_log_field_index', 'work_reminders', 'work_uploads',
      ]);
      const insertDigest = db.prepare('INSERT INTO push_digest_queue (user_id, notice_id, expires_at) VALUES (?, ?, ?) ON CONFLICT DO NOTHING');
      insertDigest.run('a', 'one', '2026-12-09T00:00:00.000Z');
      expect(insertDigest.run('a', 'one', '2026-12-09T00:00:00.000Z').changes).toBe(0);
      const claimDigest = db.prepare('UPDATE push_digest_queue SET claimed_at = ? WHERE user_id = ? AND claimed_at IS NULL RETURNING notice_id');
      expect(claimDigest.all('2026-12-08T00:00:00.000Z', 'a')).toEqual([{ notice_id: 'one' }]);
      expect(claimDigest.all('2026-12-08T00:00:00.000Z', 'a')).toEqual([]);
      expect(db.query('SELECT department_id, template_id, field_id, entry_id FROM work_log_field_index').rows)
        .toEqual([{ department_id: 'editorial', template_id: 'legacy-form', field_id: 'note', entry_id: 'old-work' }]);
      db.exec("UPDATE entities SET deleted = 1 WHERE collection = 'workLogEntries' AND id = 'old-work'");
      expect(db.query('SELECT entry_id FROM work_log_field_index').rows).toEqual([]);

      db.transaction(() => {
        const insert = db.prepare('INSERT INTO meta(key, value) VALUES (@key, @value)');
        expect(insert.run({ key: 'test', value: 'أول' }).changes).toBe(1);
        expect(() => db.transaction(() => {
          insert.run({ key: 'inner', value: 'roll back' });
          insert.run({ key: 'test', value: 'duplicate' });
        })()).toThrow(/23505/);
        insert.run({ key: 'outer', value: 'آخر' });
      })();
      expect(db.query("SELECT COUNT(*) AS total FROM meta WHERE key IN ('test', 'inner', 'outer')").rows).toEqual([{ total: 2 }]);
      expect(db.query("SELECT value FROM meta WHERE key = 'test'").rows).toEqual([{ value: 'أول' }]);

      const bytes = Buffer.from([0, 2, 255]);
      db.query("INSERT INTO news_archive_index (id, prepared, terms) VALUES ('test', $1, 'غزة')", [bytes]);
      expect(db.query('SELECT prepared FROM news_archive_index').rows[0].prepared).toEqual(bytes);
      expect(db.query("SELECT madar_julianday('broken') AS bad, madar_julianday('1970-01-01T01:00:00+01:00') AS epoch").rows)
        .toEqual([{ bad: null, epoch: 2440587.5 }]);
    } finally {
      try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { db.close(); }
    }
  });

  it('grants startup DDL its own bounded budget and retains the normal SQL timeout', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const schema = 'madar_migration_timeout_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema, timeoutMs: 2_000 });
    try {
      const normalTimeout = db.query('SHOW statement_timeout').rows;
      expect(() => db.migrateSchema(() => {
        expect(db.query('SHOW statement_timeout').rows).toEqual([{ statement_timeout: '110s' }]);
        db.exec('SELECT pg_sleep(2.1)');
        throw new Error('migration rollback probe');
      })).toThrow('migration rollback probe');
      expect(db.query('SHOW statement_timeout').rows).toEqual(normalTimeout);
    } finally {
      db.close();
    }
  });

  it('enforces one writer per schema and releases its lock on close', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    try {
      expect(() => new PostgresDatabase(testUrl!, { schema })).toThrow(/writer lock/i);
      const separate = new PostgresDatabase(testUrl!, { schema: schema + '_other' });
      separate.close();
    } finally {
      db.close();
    }
    const reopened = new PostgresDatabase(testUrl!, { schema });
    reopened.close();
  });

  it('round-trips inline SharedArrayBuffer replies and falls back to MessagePort for large and typed results', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    try {
      const row = db.query(
        `SELECT $1::text AS ar, NULL::text AS empty, $2::int4 AS n, $3::bigint AS big, $4::float8 AS flt, $5::boolean AS flag, $6::jsonb AS payload, $7::float8 AS inf`,
        ['أخبار عاجلة — مدار', 42, '9007199254740990', 3.5, true, '{"ok":true}', Infinity],
      ).rows[0];
      expect(row).toEqual({
        ar: 'أخبار عاجلة — مدار',
        empty: null,
        n: 42,
        big: 9007199254740990,
        flt: 3.5,
        flag: true,
        payload: '{"ok": true}',
        inf: Infinity,
      });

      const large = db.query<{ big: string }>("SELECT repeat('أ', 30000) AS big").rows[0].big;
      expect(large.length).toBe(30_000);
      expect(large).toBe('أ'.repeat(30_000));

      const ts = db.query<{ ts: unknown }>('SELECT NOW() AS ts').rows[0].ts;
      expect(ts).toBeInstanceOf(Date);
    } finally {
      try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { db.close(); }
    }
  });

  it('enforces strict inline JSON fidelity and falls back to MessagePort for lossy or unsupported replies', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    const inlineLen = () => Atomics.load((db as unknown as { signal: Int32Array }).signal, 2);
    try {
      // Safe scalar replies in both object mode and array mode take the inline SharedArrayBuffer path.
      const objRes = db.query(
        `SELECT $1::text AS ar, NULL::text AS empty, $2::int4 AS n, $3::bigint AS big, $4::float8 AS flt, $5::boolean AS flag, $6::jsonb AS payload`,
        ['خبر عاجل', 7, '9007199254740990', 2.25, false, '{"k":1}'],
      );
      expect(inlineLen()).toBeGreaterThan(0);
      expect(objRes.rows[0]).toEqual({
        ar: 'خبر عاجل',
        empty: null,
        n: 7,
        big: 9007199254740990,
        flt: 2.25,
        flag: false,
        payload: '{"k": 1}',
      });

      const arrRes = db.query<unknown[]>(
        `SELECT $1::text AS ar, NULL::text AS empty, $2::int4 AS n, $3::float8 AS flt, $4::boolean AS flag, $5::jsonb AS payload`,
        ['مدار', 9, 0, true, '{"ok":true}'],
        'array',
      );
      expect(inlineLen()).toBeGreaterThan(0);
      expect(Object.is(arrRes.rows[0][2], 9)).toBe(true);
      expect(Object.is(arrRes.rows[0][3], 0)).toBe(true);
      expect(arrRes.rows[0]).toEqual(['مدار', null, 9, 0, true, '{"ok": true}']);

      // Negative zero must fall back to MessagePort because JSON.stringify(-0) turns it into 0.
      const negZeroObj = db.query<{ nz: number }>(`SELECT '-0.0'::float8 AS nz`);
      expect(inlineLen()).toBe(-1);
      expect(Object.is(negZeroObj.rows[0].nz, -0)).toBe(true);

      const negZeroArr = db.query<[number]>(`SELECT '-0.0'::float4 AS nz`, [], 'array');
      expect(inlineLen()).toBe(-1);
      expect(Object.is(negZeroArr.rows[0][0], -0)).toBe(true);

      // Non-finite floats must fall back to MessagePort.
      const nonFinite = db.query<{ nan: number; ninf: number; pinf: number }>(
        `SELECT 'NaN'::float8 AS nan, '-Infinity'::float8 AS ninf, 'Infinity'::float8 AS pinf`,
      );
      expect(inlineLen()).toBe(-1);
      expect(Number.isNaN(nonFinite.rows[0].nan)).toBe(true);
      expect(nonFinite.rows[0].ninf).toBe(-Infinity);
      expect(nonFinite.rows[0].pinf).toBe(Infinity);

      // PostgreSQL json (OID 114) is parsed by pg into JS values and must fall back to MessagePort.
      const jsonCol = db.query<{ j: unknown }>(`SELECT '{"a":1,"nested":[true,null]}'::json AS j`);
      expect(inlineLen()).toBe(-1);
      expect(jsonCol.rows[0].j).toEqual({ a: 1, nested: [true, null] });

      // __proto__ column names must fall back to MessagePort in both modes.
      const protoObj = db.query(`SELECT 1 AS "__proto__"`);
      expect(inlineLen()).toBe(-1);
      expect(protoObj.fields[0].name).toBe('__proto__');

      const protoArr = db.query<[number]>(`SELECT 1 AS "__proto__"`, [], 'array');
      expect(inlineLen()).toBe(-1);
      expect(protoArr.fields[0].name).toBe('__proto__');
      expect(protoArr.rows[0]).toEqual([1]);

      // Result sets over 256 rows skip inline scanning/JSON serialization and fall back cleanly.
      const many = db.query<{ n: number }>(`SELECT generate_series(1, 257) AS n`);
      expect(inlineLen()).toBe(-1);
      expect(many.rows).toHaveLength(257);
      expect(many.rows[0].n).toBe(1);
      expect(many.rows[256].n).toBe(257);
    } finally {
      try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { db.close(); }
    }
  });


  it('prepares allowlisted hot queries once and preserves them across rollbacks and savepoint errors', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const { initializePostgresSchema } = await import('../../src/server/postgres/schema');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    try {
      initializePostgresSchema(db);

      // Queries executed during migrateSchema must not create madar_w_* prepared statements.
      db.migrateSchema(() => {
        db.query('SELECT value FROM meta WHERE key = $1', ['rev']);
      });
      const afterMigrate = db.query<{ name: string }>(
        "SELECT name FROM pg_catalog.pg_prepared_statements WHERE name LIKE 'madar_w_%'",
      ).rows;
      expect(afterMigrate).toEqual([]);

      // Unallowlisted ad-hoc query must not create a prepared statement.
      db.query('SELECT $1::text AS adhoc', ['sample']);
      expect(db.query<{ name: string }>(
        "SELECT name FROM pg_catalog.pg_prepared_statements WHERE name LIKE 'madar_w_%'",
      ).rows).toEqual([]);

      // Allowlisted hot queries executed twice register madar_w_* entries.
      expect(db.query<{ value: string }>('SELECT value FROM meta WHERE key = $1', ['rev']).rows).toHaveLength(1);
      expect(db.query<{ value: string }>('SELECT value FROM meta WHERE key = $1', ['rev']).rows).toHaveLength(1);
      db.query('SELECT * FROM entities WHERE collection = $1 AND id = $2', ['tasks', 'missing']);
      db.query('SELECT * FROM entities WHERE collection = $1 AND id = $2', ['tasks', 'missing']);
      const prepared = db.query<{ name: string; statement: string }>(
        "SELECT name, statement FROM pg_catalog.pg_prepared_statements WHERE name LIKE 'madar_w_%' ORDER BY name",
      ).rows;
      expect(prepared.length).toBe(2);
      expect(prepared.some(p => p.statement.includes('FROM meta WHERE key = $1'))).toBe(true);
      expect(prepared.some(p => p.statement.includes('FROM entities WHERE collection = $1 AND id = $2'))).toBe(true);

      // Rollback and savepoint constraint errors must not break subsequent executions.
      expect(() => db.transaction(() => {
        db.query('SELECT value FROM meta WHERE key = $1', ['rev']);
        throw new Error('rollback check');
      })()).toThrow('rollback check');
      db.transaction(() => {
        db.query('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value', ['dup_key', 'v1']);
        expect(() => db.transaction(() => {
          db.query('INSERT INTO meta (key, value) VALUES ($1, $2)', ['dup_key', 'v2']);
        })()).toThrow(/23505/);
        expect(db.query<{ value: string }>('SELECT value FROM meta WHERE key = $1', ['dup_key']).rows[0].value).toBe('v1');
      })();
      expect(db.query('SELECT * FROM entities WHERE collection = $1 AND id = $2', ['tasks', 'missing']).rows).toEqual([]);
    } finally {
      try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { db.close(); }
    }
  });

  it('pipelines BEGIN and the entry query in one RPC and recovers cleanly on rollback or entry error', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const { initializePostgresSchema } = await import('../../src/server/postgres/schema');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    try {
      initializePostgresSchema(db);
      const reqSpy = (db as unknown as { request: (req: unknown) => unknown });
      const origRequest = reqSpy.request.bind(db);
      const requests: Array<{ kind: string; begin?: boolean; text?: string }> = [];
      reqSpy.request = (req: unknown) => {
        requests.push(req as { kind: string; begin?: boolean; text?: string });
        return origRequest(req);
      };

      // Success: BEGIN + entry query share a single worker RPC, then commit.
      requests.length = 0;
      const rev = db.transactionWithBegin<{ value: string }, string>(
        { text: "SELECT value FROM meta WHERE key = 'rev' FOR UPDATE" },
        beginResult => {
          expect(requests).toHaveLength(1);
          expect(requests[0]).toMatchObject({ kind: 'query', begin: true });
          db.query("INSERT INTO meta (key, value) VALUES ('pipe_ok', '1')");
          return beginResult.rows[0].value;
        },
      )();
      expect(typeof rev).toBe('string');
      expect(db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'pipe_ok'").rows).toEqual([{ value: '1' }]);

      // Callback throw rolls back cleanly.
      expect(() => db.transactionWithBegin(
        { text: "SELECT value FROM meta WHERE key = 'rev' FOR UPDATE" },
        () => {
          db.query("INSERT INTO meta (key, value) VALUES ('pipe_rb', '1')");
          throw new Error('pipe-rollback');
        },
      )()).toThrow('pipe-rollback');
      expect(db.query("SELECT value FROM meta WHERE key = 'pipe_rb'").rows).toEqual([]);

      // SQL error in entry query after BEGIN rolls back so session remains usable.
      expect(() => db.transactionWithBegin(
        { text: 'SELECT 1 / 0 AS bad' },
        () => { throw new Error('should-not-run'); },
      )()).toThrow(/22012/);
      expect(db.query<{ ok: number }>('SELECT 1 AS ok').rows).toEqual([{ ok: 1 }]);

      // Nested call inside an existing transaction uses SAVEPOINT instead of BEGIN.
      requests.length = 0;
      db.transaction(() => {
        const inner = db.transactionWithBegin<{ ok: number }, number>(
          { text: 'SELECT 42 AS ok' },
          r => r.rows[0].ok,
        )();
        expect(inner).toBe(42);
      })();
      expect(requests.some(r => r.begin === true)).toBe(false);
    } finally {
      try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { db.close(); }
    }
  });

  it('pipelines followUp with BEGIN and commits inline only when commitIfValid returns valid=true', async () => {
    const { PostgresDatabase } = await import('../../src/server/postgres/driver');
    const { initializePostgresSchema } = await import('../../src/server/postgres/schema');
    const schema = 'madar_driver_test_' + randomBytes(8).toString('hex');
    const db = new PostgresDatabase(testUrl!, { schema });
    try {
      initializePostgresSchema(db);
      const reqSpy = (db as unknown as { request: (req: unknown) => unknown });
      const origRequest = reqSpy.request.bind(db);
      const requests: Array<{ kind: string; begin?: boolean; commitIfValid?: boolean; text?: string }> = [];
      reqSpy.request = (req: unknown) => {
        requests.push(req as { kind: string; begin?: boolean; commitIfValid?: boolean; text?: string });
        return origRequest(req);
      };

      // BEGIN + primary query + followUp + inline COMMIT on valid=true -> 2 worker RPCs total!
      requests.length = 0;
      const out = db.transactionWithBegin<{ value: string }, string>(
        {
          text: "SELECT value FROM meta WHERE key = 'rev' FOR UPDATE",
          followUp: { text: "SELECT 123 AS probe", values: [] },
        },
        (beginResult, followUpResult) => {
          expect(requests).toHaveLength(1);
          expect(followUpResult?.rows).toEqual([{ probe: 123 }]);
          db.query("INSERT INTO meta (key, value) VALUES ('inline_commit_ok', '1')", [], undefined, false, { commitIfValid: false });
          const check = db.query<{ valid: boolean }>(
            'SELECT true AS valid',
            [],
            undefined,
            false,
            { commitIfValid: true },
          );
          expect(check.rows[0].valid).toBe(true);
          expect(db.committedInTransaction).toBe(true);
          return beginResult.rows[0].value;
        },
      )();
      expect(typeof out).toBe('string');
      // No standalone COMMIT RPC after commitIfValid succeeded.
      expect(requests.some(r => r.text === 'COMMIT')).toBe(false);
      expect(db.query<{ value: string }>("SELECT value FROM meta WHERE key = 'inline_commit_ok'").rows).toEqual([{ value: '1' }]);

      // commitIfValid with valid=false must NOT commit and allows ROLLBACK cleanly.
      requests.length = 0;
      expect(() => db.transactionWithBegin(
        { text: "SELECT value FROM meta WHERE key = 'rev' FOR UPDATE" },
        () => {
          db.query("INSERT INTO meta (key, value) VALUES ('inline_commit_no', '1')");
          db.query<{ valid: boolean }>('SELECT false AS valid', [], undefined, false, { commitIfValid: true });
          expect(db.committedInTransaction).toBe(false);
          throw new Error('abort-after-invalid');
        },
      )()).toThrow('abort-after-invalid');
      expect(db.query("SELECT value FROM meta WHERE key = 'inline_commit_no'").rows).toEqual([]);
    } finally {
      try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); }
      finally { db.close(); }
    }
  });
});

it('casts JSONB candidate text searches without relying on textual JSON key spacing', async () => {
  const { compilePostgresStatement } = await import('../../src/server/postgres/statements');
  expect(compilePostgresStatement('SELECT data FROM entities WHERE instr(data, ?) > 0').text).toBe('SELECT data FROM entities WHERE strpos(CAST(data AS TEXT), $1) > 0');
  expect(compilePostgresStatement('SELECT e.data FROM entities e WHERE instr(e.data, ?) > 0').text).toBe('SELECT e.data FROM entities e WHERE strpos(CAST(e.data AS TEXT), $1) > 0');
});
