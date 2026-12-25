import type { MessagePort } from 'node:worker_threads';
import type { Client as PgClient, QueryConfig } from 'pg';

export type WorkerOptions = {
  port: MessagePort;
  signal: SharedArrayBuffer;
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
  | { kind: 'query'; text: string; values: unknown[]; rowMode?: 'array' }
  | { kind: 'exec'; text: string };

export type PostgresResult<T = Record<string, unknown>> = {
  command: string;
  rows: T[];
  rowCount: number;
  fields: { name: string; dataTypeID: number }[];
};

export type PostgresResponse = (
  | { ok: true; result?: PostgresResult }
  | { ok: false; code: string }) & { traceMs?: number; traceWindow?: { backendPid: number; backendStartEpochMs?: number; startedEpochMs: number; endedEpochMs: number } };

// This function is the entire worker entry point. Keeping its dependencies
// inside the function allows the same entry point in tsx and the CJS bundle.
function runPostgresWorker() {
  // The eval worker is CommonJS even when its parent is an ES module.
  const load: NodeRequire = require;
  const options: WorkerOptions = load('node:worker_threads').workerData;
  const signal = new Int32Array(options.signal);
  const { port } = options;
  // This self-contained eval worker must enforce the same disposable-only gate.
  const traceEnabled = process.env.NODE_ENV === 'test' && process.env.GITHUB_ACTIONS==='true' && process.env.MADAR_SEARCH_BUSINESS_TRACE === '1' &&
    /^madar_test_[a-f0-9]{12}$/.test(options.schema) && new URL(options.connectionString).hostname === '127.0.0.1' && new URL(options.connectionString).pathname==='/madar_search';
  let client: PgClient | undefined;
  let traceBackendPid: number | undefined;
  let traceBackendStartEpochMs: number | undefined;
  let connected = false;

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
    if (traceEnabled && /^madar-nrcs-business:madar_test_[a-f0-9]{12}$/.test(options.applicationName)) {
      // One PID lookup at connection startup, before measured writes. No query or user data is exported.
      const identity=(await client.query("SELECT pid,(extract(epoch from backend_start)*1000)::double precision AS start_ms FROM pg_stat_activity WHERE pid=pg_backend_pid()")).rows[0];
      traceBackendPid=Number(identity.pid); traceBackendStartEpochMs=Number(identity.start_ms);
    }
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
    const traceStartedAt = traceEnabled ? performance.now() : undefined;
    let response: PostgresResponse;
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
        const query: QueryConfig & { rowMode?: 'array'; queryMode: 'extended' } = {
          text: request.text,
          values: request.values,
          rowMode: request.rowMode,
          queryMode: 'extended',
        };
        const { command, rows, rowCount, fields } = await client.query(query);
        response = { ok: true, result: { command, rows, rowCount: rowCount ?? 0, fields } };
      }
    } catch (error) {
      // Database errors can include row values, SQL, and connection metadata.
      const rawCode = (error as { code?: unknown })?.code;
      const code = typeof rawCode === 'string' && /^[0-9A-Z]{5}$/.test(rawCode)
        ? rawCode
        : request.kind === 'connect' ? 'CONNECT_FAILED' : 'CONNECTION_LOST';
      response = { ok: false, code };
    }
    if (traceStartedAt !== undefined) {
      const traceEndedAt = performance.now();
      response.traceMs = traceEndedAt - traceStartedAt;
      if (traceBackendPid !== undefined && request.kind === 'query' && request.text === 'COMMIT') {
        response.traceWindow = { backendPid: traceBackendPid, backendStartEpochMs:traceBackendStartEpochMs, startedEpochMs: performance.timeOrigin + traceStartedAt,
          endedEpochMs: performance.timeOrigin + traceEndedAt };
      }
    }
    port.postMessage(response);
    Atomics.store(signal, 0, 1);
    Atomics.notify(signal, 0);
    if (request.kind === 'close') port.close();
  });
}

// tsx may annotate internal function names as it transpiles TypeScript.
export const postgresWorkerSource = `const __name = value => value; (${runPostgresWorker.toString()})();`;
