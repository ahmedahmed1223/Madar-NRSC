import { createRequire } from 'node:module';
import path from 'node:path';
import { MessageChannel, receiveMessageOnPort, Worker, type MessagePort } from 'node:worker_threads';
import { compilePostgresStatement } from './statements';
import { postgresWorkerSource, type PostgresRequest, type PostgresResponse, type PostgresResult, type WorkerOptions } from './worker';

type PostgresOptions = { schema?: string; acquireAppLock?: boolean; timeoutMs?: number; applicationName?: string };
export type { PostgresResult } from './worker';

const messages: Record<string, string> = {
  DRIVER_MISSING: 'The PostgreSQL driver could not be loaded',
  CONNECT_FAILED: 'Could not connect to PostgreSQL',
  CONNECTION_LOST: 'The PostgreSQL connection is unavailable. Restart the server before retrying',
  WORKER_TIMEOUT: 'The PostgreSQL operation timed out. Its outcome may be unknown. Restart the server before retrying',
  WRITER_LOCKED: 'Another MADAR server already owns the PostgreSQL writer lock for this schema',
  '28P01': 'PostgreSQL authentication failed',
  '3D000': 'The configured PostgreSQL database does not exist',
  '42501': 'The PostgreSQL role lacks permission for this operation',
  '55P03': 'The PostgreSQL lock wait expired',
  '57014': 'The PostgreSQL statement was canceled or reached its time limit',
};

export class PostgresError extends Error {
  constructor(readonly code: string) {
    super(messages[code] || `PostgreSQL rejected the operation (${code})`);
    this.name = 'PostgresError';
  }
}

/** One PostgreSQL session and one outstanding RPC at a time. */
export class PostgresDatabase {
  private static readonly INLINE_REPLY_BYTES = 65_536;
  private static readonly compiledStatements = new Map<string, ReturnType<typeof compilePostgresStatement>>();
  readonly schema: string;
  private readonly timeoutMs: number;
  private startupMigration = false;
  private readonly port: MessagePort;
  private readonly worker: Worker;
  private readonly signal = new Int32Array(new SharedArrayBuffer(4 * Int32Array.BYTES_PER_ELEMENT));
  private readonly replyBuffer = new SharedArrayBuffer(PostgresDatabase.INLINE_REPLY_BYTES);
  private readonly replyView = Buffer.from(this.replyBuffer);
  private closed = false;
  private transactionDepth = 0;
  private lastFollowUpResult?: PostgresResult;
  private txCommittedByQuery = false;

  constructor(connectionString: string, options: PostgresOptions = {}) {
    this.schema = options.schema ?? 'public';
    this.timeoutMs = options.timeoutMs ?? 10_000;
    if (!/^[a-z_][a-z0-9_]{0,62}$/.test(this.schema) || /^(pg_|information_schema$)/.test(this.schema)) {
      throw new Error('Invalid PostgreSQL schema name');
    }
    if (!Number.isInteger(this.timeoutMs) || this.timeoutMs < 100 || this.timeoutMs > 120_000) {
      throw new Error('Invalid PostgreSQL operation timeout');
    }
    let pgPath: string;
    try {
      const requireFromServer = createRequire(typeof __filename === 'string' && path.isAbsolute(__filename) ? __filename : path.resolve('package.json'));
      pgPath = requireFromServer.resolve('pg');
    } catch {
      throw new PostgresError('DRIVER_MISSING');
    }
    const { port1, port2 } = new MessageChannel();
    this.port = port1;
    const workerData: WorkerOptions = {
      port: port2, signal: this.signal.buffer as SharedArrayBuffer, replyBuffer: this.replyBuffer,
      pgPath, connectionString,
      schema: this.schema, acquireAppLock: options.acquireAppLock ?? true, timeoutMs: this.timeoutMs,
      applicationName: options.applicationName ?? 'madar-nrcs',
    };
    try {
      this.worker = new Worker(postgresWorkerSource, { eval: true, execArgv: [], transferList: [port2], workerData });
    } catch {
      port1.close();
      port2.close();
      throw new PostgresError('CONNECT_FAILED');
    }
    this.worker.on('error', () => this.dispose());
    this.worker.on('exit', () => this.dispose());
    this.worker.unref();
    try {
      this.request({ kind: 'connect' });
    } catch (error) {
      this.close();
      throw error;
    }
  }

  get open() { return !this.closed && Atomics.load(this.signal, 1) === 0; }
  get committedInTransaction(): boolean { return this.txCommittedByQuery; }
  takeFollowUpResult<R = Record<string, unknown>>(): PostgresResult<R> | undefined {
    const value = this.lastFollowUpResult;
    this.lastFollowUpResult = undefined;
    return value as PostgresResult<R> | undefined;
  }

  close() {
    if (this.closed) return;
    try { this.request({ kind: 'close' }); }
    catch { /* A failed session is terminated below. */ }
    finally { this.dispose(); }
  }

  private dispose() {
    if (this.closed) return;
    this.closed = true;
    this.port.close();
    void this.worker.terminate().catch(() => {});
  }

  private request(request: PostgresRequest): Extract<PostgresResponse, { ok: true }> {
    if (!this.open) throw new PostgresError('CONNECTION_LOST');
    Atomics.store(this.signal, 0, 0);
    Atomics.store(this.signal, 2, -1);
    this.port.postMessage(request);
    const deadline = performance.now() + (this.startupMigration ? 120_000 : this.timeoutMs);
    // An expired operation can have reached COMMIT, so never reconnect or replay here.
    // Loop until signal[0] actually transitions: a delayed notify from the prior RPC
    // can wake Atomics.wait while signal[0] is still 0 and signal[2] is -1.
    while (Atomics.load(this.signal, 0) === 0) {
      const remaining = deadline - performance.now();
      if (remaining <= 0 || (Atomics.wait(this.signal, 0, 0, remaining) === 'timed-out' && Atomics.load(this.signal, 0) === 0)) {
        this.dispose();
        throw new PostgresError('WORKER_TIMEOUT');
      }
    }
    const inlineLen = Atomics.load(this.signal, 2);
    let response: PostgresResponse | undefined;
    if (inlineLen > 0 && inlineLen <= PostgresDatabase.INLINE_REPLY_BYTES) {
      try {
        response = JSON.parse(this.replyView.toString('utf8', 0, inlineLen)) as PostgresResponse;
      } catch {
        response = undefined;
      }
    } else if (inlineLen <= 0) {
      // Fallback MessagePort replies can become visible slightly after the futex notification.
      while (performance.now() < deadline) {
        response = receiveMessageOnPort(this.port)?.message as PostgresResponse | undefined;
        if (response) break;
        const remaining = deadline - performance.now();
        if (remaining > 0) Atomics.wait(this.signal, 0, 1, Math.min(1, remaining));
      }
    }
    if (!response) {
      this.dispose();
      throw new PostgresError('CONNECTION_LOST');
    }
    if (response.ok === false) {
      if (response.code === 'CONNECTION_LOST') this.dispose();
      throw new PostgresError(response.code);
    }
    return response;
  }

  exec(text: string) { this.request({ kind: 'exec', text }); }

  query<T = Record<string, unknown>>(
    text: string,
    values: unknown[] = [],
    rowMode?: 'array',
    begin?: boolean,
    extra?: { followUp?: { text: string; values: unknown[] }; commitIfValid?: boolean },
  ): PostgresResult<T> {
    this.lastFollowUpResult = undefined;
    const response = this.request({
      kind: 'query',
      text,
      values,
      rowMode,
      prepare: !this.startupMigration,
      ...(begin && { begin: true }),
      ...(extra?.followUp && { followUp: extra.followUp }),
      ...(extra?.commitIfValid && { commitIfValid: true }),
    });
    this.lastFollowUpResult = response.followUpResult;
    if (response.committed) this.txCommittedByQuery = true;
    const result = response.result!;
    // MessagePort structured cloning turns Buffers into Uint8Arrays.
    for (const [index, field] of result.fields.entries()) {
      if (field.dataTypeID !== 17) continue; // bytea
      for (const row of result.rows) {
        const key = rowMode === 'array' ? index : field.name;
        const value = row[key];
        if (value instanceof Uint8Array) row[key] = Buffer.from(value);
      }
    }
    return result as PostgresResult<T>;
  }

  prepare(text: string) {
    let statement = PostgresDatabase.compiledStatements.get(text);
    if (!statement) {
      statement = compilePostgresStatement(text);
      if (PostgresDatabase.compiledStatements.size >= 256) {
        const oldest = PostgresDatabase.compiledStatements.keys().next().value;
        if (oldest !== undefined) PostgresDatabase.compiledStatements.delete(oldest);
      }
      PostgresDatabase.compiledStatements.set(text, statement);
    }
    const execute = (...args: unknown[]) => this.query(statement.text, statement.bind(args));
    return {
      get: (...args: unknown[]) => execute(...args).rows[0],
      all: (...args: unknown[]) => execute(...args).rows,
      run: (...args: unknown[]) => ({ changes: execute(...args).rowCount }),
    };
  }

  migrateSchema<T>(fn: () => T): T {
    if (this.transactionDepth) throw new Error('Schema migration must start outside a transaction');
    this.startupMigration = true;
    try {
      return this.transaction(() => {
        // Get a SQL cancellation reply before the worker deadline.
        this.exec('SET LOCAL statement_timeout = 110000');
        return fn();
      })();
    } finally {
      this.startupMigration = false;
    }
  }

  transaction<T>(fn: () => T) {
    return (): T => {
      const depth = this.transactionDepth;
      const savepoint = `madar_nested_${depth}`;
      this.exec(depth ? `SAVEPOINT ${savepoint}` : 'BEGIN');
      this.transactionDepth = depth + 1;
      try {
        const result = fn();
        if (result && typeof (result as { then?: unknown }).then === 'function') {
          throw new Error('PostgreSQL transaction callbacks must be synchronous');
        }
        if (depth) {
          this.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } else if (this.query('COMMIT').command !== 'COMMIT') {
          throw new Error('PostgreSQL rolled back the transaction');
        }
        return result;
      } catch (error) {
        try { this.exec(depth ? `ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}` : 'ROLLBACK'); }
        catch { /* Preserve the original error, including an ambiguous commit. */ }
        throw error;
      } finally {
        this.transactionDepth = depth;
      }
    };
  }

  transactionWithBegin<R = Record<string, unknown>, T = void>(
    beginQuery: { text: string; values?: unknown[]; followUp?: { text: string; values: unknown[] } },
    fn: (beginResult: PostgresResult<R>, followUpResult?: PostgresResult) => T,
  ): () => T {
    return (): T => {
      const depth = this.transactionDepth;
      const savepoint = `madar_nested_${depth}`;
      if (depth) this.exec(`SAVEPOINT ${savepoint}`);
      else this.txCommittedByQuery = false;
      this.transactionDepth = depth + 1;
      try {
        const beginResult = this.query<R>(
          beginQuery.text,
          beginQuery.values ?? [],
          undefined,
          !depth,
          !depth && beginQuery.followUp ? { followUp: beginQuery.followUp } : undefined,
        );
        const followUpResult = !depth && beginQuery.followUp ? this.takeFollowUpResult() : undefined;
        const result = fn(beginResult, followUpResult);
        if (result && typeof (result as { then?: unknown }).then === 'function') {
          throw new Error('PostgreSQL transaction callbacks must be synchronous');
        }
        if (depth) {
          this.exec(`RELEASE SAVEPOINT ${savepoint}`);
        } else if (!this.txCommittedByQuery && this.query('COMMIT').command !== 'COMMIT') {
          throw new Error('PostgreSQL rolled back the transaction');
        }
        return result;
      } catch (error) {
        if (depth) {
          try { this.exec(`ROLLBACK TO SAVEPOINT ${savepoint}; RELEASE SAVEPOINT ${savepoint}`); }
          catch { /* Preserve the original error, including an ambiguous commit. */ }
        } else if (!this.txCommittedByQuery) {
          try { this.exec('ROLLBACK'); }
          catch { /* Preserve the original error, including an ambiguous commit. */ }
        }
        throw error;
      } finally {
        this.transactionDepth = depth;
        if (!depth) this.txCommittedByQuery = false;
      }
    };
  }
}
