import { Pool, types, type PoolClient } from "pg";
import { PostgresCommandTimeout, withPostgresDeadline } from "./deadline";
import { compilePostgresStatement } from "./statements";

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
	constructor(
		connectionString: string,
		private readonly schema: string,
		max = 4,
	) {
		if (
			!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) ||
			/^(pg_|information_schema$)/.test(schema)
		)
			throw new Error("Invalid PostgreSQL read schema");
		this.pool = new Pool({
			connectionString,
			max,
			connectionTimeoutMillis: 5000,
			idleTimeoutMillis: 30000,
			allowExitOnIdle: true,
			application_name: "madar-nrcs-read",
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

	async read<T>(read: (session: AsyncReadSession) => Promise<T>, totalTimeoutMs?: number): Promise<T> {
		const client = await this.pool.connect();
		let broken = false;
		const until = totalTimeoutMs === undefined ? Infinity : performance.now() + totalTimeoutMs;
		const run = async <V>(execute: () => Promise<V>) => {
			try { return await withPostgresDeadline(execute, Math.min(12_000, until - performance.now())); }
			catch (error) {
				if (error instanceof PostgresCommandTimeout) broken = true;
				throw error;
			}
		};
		try {
			await run(() => client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY"));
			await run(() => client.query(
				"SELECT set_config('search_path', quote_ident($1), true), set_config('statement_timeout', '10000', true), set_config('lock_timeout', '2000', true), set_config('TimeZone', 'UTC', true)",
				[this.schema],
			));
			const session = this.session(client, run);
			session.checkpoint = () => { if (performance.now() >= until) throw new PostgresCommandTimeout(); };
			const result = await read(session);
			await run(() => client.query("COMMIT"));
			return result;
		} catch (error) {
			try {
				if (!broken) await withPostgresDeadline(() => client.query("ROLLBACK"), 12_000);
			} catch {
				broken = true;
			}
			throw error;
		} finally {
			client.release(broken);
		}
	}

	private session(client: PoolClient, run: <T>(execute: () => Promise<T>) => Promise<T>): AsyncReadSession {
		return {
			all: async <T>(sql: string, ...args: unknown[]) => {
				const statement = compilePostgresStatement(sql);
				return (await run(() => client.query(statement.text, statement.bind(args))))
					.rows as T[];
			},
		};
	}

	close(): Promise<void> {
		return this.pool.end();
	}
}
