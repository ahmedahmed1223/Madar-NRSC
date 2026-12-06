import { Pool } from 'pg';
import { withPostgresDeadline } from './deadline';
import { compilePostgresStatement } from './statements';

/**
 * Native PostgreSQL writes. Each command is one atomic statement. Legacy callers
 * still use the synchronous writer, so locks must never span an await in Node.
 */
export class PostgresWritePool {
  private readonly pool: Pool;

  constructor(connectionString: string) {
    this.pool = new Pool({
      connectionString, max: 2, connectionTimeoutMillis: 5000, idleTimeoutMillis: 30000,
      allowExitOnIdle: true, application_name: 'madar-nrcs-write',
      statement_timeout: 7500, lock_timeout: 2000,
    });
    this.pool.on('error', () => { /* A failed idle connection is discarded by pg. */ });
  }

  async command<T extends object>(sql: string, args: Record<string, unknown>) {
    const statement = compilePostgresStatement(sql);
    const client = await this.pool.connect();
    let discard = false;
    try {
      // Never retry here. A connection failure can arrive after the server committed.
      const result = await withPostgresDeadline(() => client.query<T>(statement.text, statement.bind([args])), 10_000);
      return result.rows[0];
    } catch (error) {
      discard = true;
      throw error;
    } finally { client.release(discard); }
  }

  close() { return this.pool.end(); }
}
