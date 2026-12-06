import { Pool, types, type PoolClient } from "pg";
import { compilePostgresStatement } from "./statements";

export interface AsyncReadSession {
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

	async read<T>(read: (session: AsyncReadSession) => Promise<T>): Promise<T> {
		const client = await this.pool.connect();
		let broken = false;
		try {
			await client.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY");
			await client.query(
				"SELECT set_config('search_path', quote_ident($1), true), set_config('statement_timeout', '10000', true), set_config('lock_timeout', '2000', true), set_config('TimeZone', 'UTC', true)",
				[this.schema],
			);
			const result = await read(this.session(client));
			await client.query("COMMIT");
			return result;
		} catch (error) {
			try {
				await client.query("ROLLBACK");
			} catch {
				broken = true;
			}
			throw error;
		} finally {
			client.release(broken);
		}
	}

	private session(client: PoolClient): AsyncReadSession {
		return {
			all: async <T>(sql: string, ...args: unknown[]) => {
				const statement = compilePostgresStatement(sql);
				return (await client.query(statement.text, statement.bind(args)))
					.rows as T[];
			},
		};
	}

	close(): Promise<void> {
		return this.pool.end();
	}
}
