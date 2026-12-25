import { Pool, types, type PoolClient } from "pg";
import { PostgresCommandTimeout, withPostgresDeadline } from "./deadline";
import { compilePostgresStatement } from "./statements";
import { acquireTaskLauncherConnection } from "./taskLauncherAcquisition";
import { indexedReadDiagnosticName } from "./businessTrace";

class ReadPoolDrainError extends Error {}

const BEGIN_READ = "BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY";
const CONFIGURE_READ = "SELECT set_config('search_path', quote_ident($1), true), set_config('statement_timeout', '10000', true), set_config('lock_timeout', '2000', true), set_config('TimeZone', 'UTC', true)";

export interface AsyncReadSession {
	checkpoint?: () => void;
	all<T = Record<string, unknown>>(
		sql: string,
		...args: unknown[]
	): Promise<T[]>;
}

/** Dedicated, bounded read connections; never used inside synchronous write transactions. */
export class PostgresReadPool {
	private readonly pool: Pool;
	private readonly diagnosticName?: string;
	private readonly setupBatch?: string;
	private absoluteReadsPending = 0;
	private readonly statements?: Map<string, ReturnType<typeof compilePostgresStatement>>;
	private readonly prepared?: Map<string, string>;
	constructor(
		connectionString: string,
		private readonly schema: string,
		max = 4,
		private readonly maxAbsoluteReads = 1,
		options?: { reuseSql: boolean; batchSetup?: boolean; prepare?: readonly string[]; diagnosticIndexed?: boolean },
	) {
		if (
			!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
			/^(pg_|information_schema$)/.test(schema)
		)
			throw new Error("Invalid PostgreSQL read schema");
		if (!Number.isSafeInteger(maxAbsoluteReads) || maxAbsoluteReads < 1 || maxAbsoluteReads > max)
			throw new Error("Invalid PostgreSQL absolute read capacity");
		if (options?.reuseSql) this.statements = new Map();
		if (options?.prepare) {
			this.prepared = new Map(options.prepare.map((sql, index) => [sql, 'madar_read_' + index]));
		}
		// PostgreSQL accepts multiple statements in a simple query without parameters.
		// Only the strictly validated, fixed pool schema is used here. All user data
		// stays bound separately in the read statements following setup.
		if (options?.batchSetup)
			this.setupBatch = `${BEGIN_READ}; ${CONFIGURE_READ.replace("$1", `'${schema}'`)}`;
		this.diagnosticName = indexedReadDiagnosticName(schema, connectionString, options?.diagnosticIndexed === true);
		this.pool = new Pool({
			connectionString,
			max,
			connectionTimeoutMillis: 5000,
			idleTimeoutMillis: 30000,
			allowExitOnIdle: true,
			application_name: this.diagnosticName ?? "madar-nrcs-read",
			types: {
				getTypeParser: (oid, format) => {
					if ([20, 1700].includes(oid))
						return (value: string) => {
							const n = Number(value);
							return Number.isSafeInteger(n) ? n : value;
						};
					if ([114, 3802].includes(oid)) return (value: string) => value;
					return types.getTypeParser(oid, format);
				},
			},
		});
		this.pool.on("error", () => {
			/* pg evicts the failed idle connection; no writes to replay. */
		});
	}

	/** Diagnostic only: force pending counters to shared memory on every existing idle reader.
	 * Called outside measured rounds. Hold each checkout to prevent selecting one connection twice. */
	async flushDiagnosticReadStats(): Promise<number[]> {
		if (!this.diagnosticName || this.absoluteReadsPending || this.pool.waitingCount ||
			!this.pool.totalCount || this.pool.totalCount !== this.pool.idleCount) throw new Error("Diagnostic readers are not completely idle");
		const count = this.pool.totalCount;
		const clients: PoolClient[] = [];
		try {
			for (let i = 0; i < count; i++) clients.push(await this.pool.connect());
			if (this.pool.totalCount !== count || this.pool.waitingCount) throw new Error("Reader population changed at boundary");
			const pids: number[] = [];
			for (const client of clients) {
				const { rows: [row] } = await client.query("SELECT pg_backend_pid() AS pid, pg_stat_force_next_flush()");
				if (!Number.isInteger(row.pid) || row.pid <= 0 || pids.includes(row.pid)) throw new Error("Uncertified reader PID");
				pids.push(row.pid);
			}
			return pids;
		} finally { for (const client of clients) client.release(); }
	}

	async read<T>(read: (session: AsyncReadSession) => Promise<T>, totalTimeoutMs?: number,
		admit?: () => Promise<boolean>,
	): Promise<T> {
		const client = await this.pool.connect();
		const until = totalTimeoutMs === undefined ? Infinity : performance.now() + totalTimeoutMs;
		if (admit) {
			try {
				if (!await admit()) throw new PostgresCommandTimeout();
			} catch (error) {
				client.release();
				throw error;
			}
		}
		return this.readClient(client, read, until, false);
	}

	/** Bounded absolute-budget read. Retain admission until drained, even if the result settles first. */
	readBefore<T>(read: (session: AsyncReadSession) => Promise<T>, deadlineAt: number,
		admit?: () => Promise<boolean>,
	): {
		result: Promise<T>;
		drained: Promise<void>;
	} {
		if (this.absoluteReadsPending >= this.maxAbsoluteReads) return {
			result: Promise.reject(new Error("Absolute-budget read already pending")),
			drained: Promise.resolve(),
		};
		if (!Number.isFinite(deadlineAt) || performance.now() >= deadlineAt) return {
			result: Promise.reject(new PostgresCommandTimeout()),
			drained: Promise.resolve(),
		};
		this.absoluteReadsPending++;
		const attempt = acquireTaskLauncherConnection(() => this.pool.connect(), deadlineAt);
		const work = attempt.result.then(client => this.readClient(client, read, deadlineAt, true, admit));
		const settled = work.then(() => undefined, (failure: unknown) => {
			if (failure instanceof ReadPoolDrainError) throw failure;
		});
		const drained = Promise.all([attempt.drained, settled]).then(([checkout]) => {
			if (checkout === "release-failed") throw new Error("Late read checkout could not be released");
			this.absoluteReadsPending--;
		});
		const result = withPostgresDeadline(() => work, deadlineAt - performance.now()).then(value => {
			if (performance.now() >= deadlineAt) throw new PostgresCommandTimeout();
			return value;
		});
		return { result, drained };
	}

	private async readClient<T>(client: PoolClient, read: (session: AsyncReadSession) => Promise<T>, until: number, absolute: boolean,
		admit?: () => Promise<boolean>,
	): Promise<T> {
		let broken = false;
		let closed = false;
		let transactionRequested = false;
		const run = async <V>(execute: () => Promise<V>) => {
			try { return await withPostgresDeadline(() => {
				if (absolute && (closed || performance.now() >= until)) throw new PostgresCommandTimeout();
				return execute();
			}, Math.min(12_000, until - performance.now())); }
			catch (error) {
				if (error instanceof PostgresCommandTimeout) broken = true;
				throw error;
			}
		};
		try {
			// A save can arrive while the pool is handing off this connection.
			if (admit && !await admit()) throw new PostgresCommandTimeout();
			await run(() => {
				transactionRequested = true;
				return client.query(this.setupBatch ?? BEGIN_READ);
			});
			if (!this.setupBatch) await run(() => client.query(CONFIGURE_READ, [this.schema]));
			const session = this.session(client, run);
			session.checkpoint = () => { if (performance.now() >= until) throw new PostgresCommandTimeout(); };
			const result = absolute ? await run(() => read(session)) : await read(session);
			await run(() => client.query("COMMIT"));
			return result;
		} catch (error) {
			try {
				if (transactionRequested && absolute && performance.now() >= until) broken = true;
				if (transactionRequested && !broken) await withPostgresDeadline(() => client.query("ROLLBACK"),
					absolute ? Math.min(12_000, until - performance.now()) : 12_000);
			} catch {
				broken = true;
			}
			throw error;
		} finally {
			closed = true;
			if (absolute && broken) {
				// Wait for pg-pool to remove the physical connection, not merely for
				// the caller's promise to have timed out.
				await new Promise<void>((resolve, reject) => {
					const removed = (value: PoolClient) => {
						if (value !== client) return;
						this.pool.off("remove", removed);
						resolve();
					};
					this.pool.on("remove", removed);
					try { client.release(true); }
					catch {
						this.pool.off("remove", removed);
						reject(new ReadPoolDrainError("Timed-out read connection could not be removed"));
					}
				});
			} else {
				try { client.release(broken); }
				catch (error) {
					// A failed return cannot certify release of an absolute-read admission.
					if (absolute) throw new ReadPoolDrainError("Read connection could not be returned to the pool");
					throw error;
				}
			}
		}
	}

	private session(client: PoolClient, run: <T>(execute: () => Promise<T>) => Promise<T>): AsyncReadSession {
		return {
			all: async <T>(sql: string, ...args: unknown[]) => {
				// Cache only the static SQL translation in the dedicated search pool.
				// Each call still binds new arguments and executes a fresh statement.
				let statement = this.statements?.get(sql);
				if (!statement) {
					statement = compilePostgresStatement(sql);
					if (this.statements && this.statements.size < 16 && sql.length <= 16384)
						this.statements.set(sql, statement);
				}
				const name = this.prepared?.get(sql);
				const values = statement.bind(args);
				return (await run(() => name ? client.query({ name, text: statement.text, values }) : client.query(statement.text, values)))
					.rows as T[];
			},
		};
	}

	close(): Promise<void> {
		return this.pool.end();
	}
}
