import type { MessagePort } from 'node:worker_threads';
import type { Client as PgClient, QueryConfig } from 'pg';

export type WorkerOptions = {
  port: MessagePort;
  signal: SharedArrayBuffer;
  replyBuffer: SharedArrayBuffer;
  pgPath: string;
  connectionString: string;
  schema: string;
  acquireAppLock: boolean;
  timeoutMs: number;
  applicationName: string;
};

export type PostgresRequest =
  | { kind: 'connect' }
  | { kind: 'close' }
  | { kind: 'query'; text: string; values: unknown[]; rowMode?: 'array'; prepare?: boolean; begin?: boolean; followUp?: { text: string; values: unknown[] }; commitIfValid?: boolean }
  | { kind: 'exec'; text: string };

export type PostgresResult<T = Record<string, unknown>> = {
  command: string;
  rows: T[];
  rowCount: number;
  fields: { name: string; dataTypeID: number }[];
};

export type PostgresResponse =
  | { ok: true; result?: PostgresResult; followUpResult?: PostgresResult; committed?: boolean }
  | { ok: false; code: string };

// This function is the entire worker entry point. Keeping its dependencies
// inside the function allows the same entry point in tsx and the CJS bundle.
function runPostgresWorker() {
  // The eval worker is CommonJS even when its parent is an ES module.
  const load: NodeRequire = require;
  const options: WorkerOptions = load('node:worker_threads').workerData;
  const signal = new Int32Array(options.signal);
  const replyBuf = Buffer.from(options.replyBuffer);
  const { port } = options;
  const INLINE_OIDS = new Set([16, 19, 20, 21, 23, 25, 26, 700, 701, 1042, 1043, 1700, 3802]);
  const preparedNames = new Map<string, string>();
  let nextPreparedId = 0;
  let client: PgClient | undefined;
  let connected = false;

  function isFixedPlanSql(rawSql: string) {
    if (rawSql.length > 2048 || rawSql.includes(';')) return false;
    const sql = rawSql.trimStart();
    return (
      sql === 'SELECT 1 AS ok' ||
      sql === 'SELECT pg_advisory_xact_lock(hashtext($1))' ||
      sql.startsWith('SELECT value FROM meta WHERE key = ') ||
      sql.startsWith("SELECT value AS rev, (SELECT value FROM meta WHERE key = 'db_id') AS db_id") ||
      sql.startsWith('INSERT INTO meta (key, value) VALUES ($1, $2) ON CONFLICT(key) DO UPDATE SET value = excluded.value') ||
      sql.startsWith('SELECT * FROM sessions WHERE id = $1') ||
      sql.startsWith('UPDATE sessions SET last_seen_at = $1 WHERE id = $2') ||
      sql.startsWith('SELECT * FROM user_credentials WHERE user_id = $1') ||
      sql === 'SELECT * FROM entities WHERE collection = $1 AND id = $2' ||
      sql === 'SELECT position FROM entities WHERE collection = $1 AND deleted = 0 ORDER BY position ASC LIMIT 1' ||
      sql === 'SELECT position FROM entities WHERE collection = $1 AND deleted = 0 ORDER BY position DESC LIMIT 1' ||
      sql === 'SELECT MIN(position) AS min, MAX(position) AS max FROM entities WHERE collection = $1 AND deleted = 0' ||
      sql === 'SELECT slot, kind FROM work_reminders WHERE collection = $1 AND entity_id = $2' ||
      (sql.startsWith('SELECT EXISTS (') && sql.includes('pg_catalog.pg_locks')) ||
      (sql.startsWith('WITH revision AS (') && sql.includes('INSERT INTO entities AS stored')) ||
      sql.startsWith('WITH rev_lock AS MATERIALIZED (') ||
      sql.startsWith('WITH sess AS MATERIALIZED (') ||
      sql.startsWith('WITH lock_guard AS MATERIALIZED (') ||
      (sql.startsWith('WITH head AS MATERIALIZED (') && sql.includes("FROM meta WHERE key = 'rev'")) ||
      sql.startsWith('WITH locked_session AS MATERIALIZED (') ||
      (sql.startsWith('SELECT collection, id, data, position, version, rev, deleted,') && sql.includes('AS access_rows'))
    );
  }

  function buildPreparedQuery(text: string, values: unknown[], rowMode: 'array' | undefined, allowPrepare: boolean) {
    const query: QueryConfig & { rowMode?: 'array'; queryMode: 'extended'; name?: string } = {
      text,
      values,
      rowMode,
      queryMode: 'extended',
    };
    if (allowPrepare && isFixedPlanSql(text)) {
      const key = text + '\0' + (rowMode ?? '');
      let name = preparedNames.get(key);
      if (!name && preparedNames.size < 64) {
        name = 'madar_w_' + nextPreparedId++;
        preparedNames.set(key, name);
      }
      if (name) query.name = name;
    }
    return query;
  }

  function isInlineValue(value: unknown): boolean {
    if (value === null || typeof value === 'boolean' || typeof value === 'string') return true;
    if (typeof value === 'number') return Number.isFinite(value) && !Object.is(value, -0);
    return false;
  }

  function canInlineResult(result: PostgresResult, isArrayMode: boolean) {
    const { command, rowCount, fields, rows } = result;
    if ((typeof command !== 'string' && command !== null) || typeof rowCount !== 'number' || !Number.isFinite(rowCount) || Object.is(rowCount, -0)) {
      return false;
    }
    if (rows.length > 256) return false;
    for (let i = 0; i < fields.length; i++) {
      const field = fields[i];
      if (!INLINE_OIDS.has(field.dataTypeID)) return false;
      if (typeof field.name !== 'string' || field.name === '__proto__') return false;
    }
    for (let r = 0; r < rows.length; r++) {
      const row = rows[r];
      if (isArrayMode) {
        if (!Array.isArray(row) || row.length !== fields.length) return false;
        for (let i = 0; i < row.length; i++) {
          if (!isInlineValue(row[i])) return false;
        }
      } else {
        if (!row || typeof row !== 'object' || Array.isArray(row)) return false;
        const keys = Object.keys(row);
        for (let i = 0; i < keys.length; i++) {
          const key = keys[i];
          if (key === '__proto__' || !isInlineValue(row[key])) return false;
        }
      }
    }
    return true;
  }

  function canInline(response: PostgresResponse, isArrayMode: boolean) {
    if (!response.ok) return true;
    if (response.result && !canInlineResult(response.result, isArrayMode)) return false;
    if (response.followUpResult && !canInlineResult(response.followUpResult, false)) return false;
    return true;
  }

  async function connect() {
    const pg: typeof import('pg') = load(options.pgPath);
    const parseNumber = (value: string) => {
      const number = Number(value);
      return Number.isFinite(number) && Math.abs(number) <= Number.MAX_SAFE_INTEGER ? number : value;
    };
    pg.types.setTypeParser(3802, value => value); // Preserve JSON text at the existing repository boundary.
    pg.types.setTypeParser(20, parseNumber); // bigint, including COUNT
    pg.types.setTypeParser(1700, parseNumber); // numeric, including SUM(bigint)
    const serverTimeout = Math.max(50, Math.floor(options.timeoutMs * 0.75));
    client = new pg.Client({
      connectionString: options.connectionString,
      application_name: options.applicationName,
      connectionTimeoutMillis: Math.max(50, Math.floor(options.timeoutMs / 2)),
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
    });
    const disconnected = () => { connected = false; Atomics.store(signal, 1, 1); };
    client.on('error', disconnected);
    client.on('end', disconnected);
    await client.connect();
    await client.query(`SELECT
      pg_catalog.set_config('statement_timeout', $1, false),
      pg_catalog.set_config('lock_timeout', $2, false),
      pg_catalog.set_config('idle_in_transaction_session_timeout', $1, false),
      pg_catalog.set_config('TimeZone', 'UTC', false),
      pg_catalog.set_config('search_path', pg_catalog.quote_ident($3), false)`,
    [String(serverTimeout), String(Math.min(2_000, serverTimeout)), options.schema]);
    if (options.acquireAppLock) {
      const { rows } = await client.query(`SELECT pg_catalog.pg_try_advisory_lock(
        pg_catalog.hashtext(pg_catalog.current_database()), pg_catalog.hashtext('madar-writer:' || $1::text)) AS acquired`, [options.schema]);
      if (!rows[0]?.acquired) return { ok: false, code: 'WRITER_LOCKED' } as const;
    }
    connected = true;
    return { ok: true } as const;
  }

  port.on('message', async (request: PostgresRequest) => {
    let response: PostgresResponse;
    let isArrayMode = false;
    try {
      if (request.kind === 'connect') {
        response = await connect();
      } else if (request.kind === 'close') {
        connected = false;
        await client?.end();
        response = { ok: true };
      } else if (!connected || !client) {
        response = { ok: false, code: 'CONNECTION_LOST' };
      } else if (request.kind === 'exec') {
        await client.query(request.text);
        response = { ok: true };
      } else {
        isArrayMode = request.rowMode === 'array';
        const query = buildPreparedQuery(request.text, request.values, request.rowMode, request.prepare !== false);
        let result;
        let followUpRaw;
        let committed: boolean | undefined;
        if (request.begin) {
          await client.query('BEGIN');
          result = await client.query(query);
          if (request.followUp) {
            followUpRaw = await client.query(buildPreparedQuery(request.followUp.text, request.followUp.values, undefined, request.prepare !== false));
          }
        } else {
          result = await client.query(query);
        }
        if (request.commitIfValid && !isArrayMode && result.rows.length > 0 &&
            (result.rows[0] as { valid?: unknown } | undefined)?.valid === true) {
          const commitRes = await client.query('COMMIT');
          committed = commitRes.command === 'COMMIT';
        }
        const { command, rows, rowCount, fields } = result;
        response = {
          ok: true,
          result: {
            command,
            rows,
            rowCount: rowCount ?? 0,
            fields: fields.map(field => ({ name: field.name, dataTypeID: field.dataTypeID })),
          },
          ...(followUpRaw && {
            followUpResult: {
              command: followUpRaw.command,
              rows: followUpRaw.rows,
              rowCount: followUpRaw.rowCount ?? 0,
              fields: followUpRaw.fields.map(field => ({ name: field.name, dataTypeID: field.dataTypeID })),
            },
          }),
          ...(committed !== undefined && { committed }),
        };
      }
    } catch (error) {
      // Database errors can include row values, SQL, and connection metadata.
      const rawCode = (error as { code?: unknown })?.code;
      const code = typeof rawCode === 'string' && /^[0-9A-Z]{5}$/.test(rawCode)
        ? rawCode
        : request.kind === 'connect' ? 'CONNECT_FAILED' : 'CONNECTION_LOST';
      response = { ok: false, code };
    }
    let inlineLen = -1;
    if (canInline(response, isArrayMode)) {
      try {
        const json = JSON.stringify(response);
        if (typeof json === 'string') {
          const byteLen = Buffer.byteLength(json, 'utf8');
          if (byteLen > 0 && byteLen <= replyBuf.byteLength && replyBuf.write(json, 0, 'utf8') === byteLen) {
            inlineLen = byteLen;
          }
        }
      } catch {
        inlineLen = -1;
      }
    }
    Atomics.store(signal, 2, inlineLen);
    if (inlineLen < 0) port.postMessage(response);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    if (request.kind === 'close') port.close();
  });
}

// tsx may annotate internal function names as it transpiles TypeScript.
export const postgresWorkerSource = `const __name = value => value; (${runPostgresWorker.toString()})();`;
