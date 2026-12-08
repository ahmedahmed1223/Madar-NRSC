// Test-only disposable rehearsal. No application imports, runtime switch, or provider executor.
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { Client } from 'pg';

export type ShadowKey = Readonly<{ event: number; ruleVersion: number; action: 'record-shadow' | 'record-shadow-alt' }>;
type Receipt = Readonly<{ result: 'would-run'; receipt: string }>;
type Row = Receipt;
const table = 'shadow_claim';
const effect = 'shadow_effect';
const schemaSql = `CREATE TABLE ${table} (
  event INTEGER NOT NULL, rule_version INTEGER NOT NULL, action TEXT NOT NULL CHECK(action IN ('record-shadow', 'record-shadow-alt')),
  result TEXT NOT NULL CHECK(result = 'would-run'), receipt TEXT NOT NULL UNIQUE,
  PRIMARY KEY(event, rule_version, action)
);
CREATE TABLE ${effect} (
  receipt TEXT PRIMARY KEY REFERENCES ${table}(receipt)
);`;
const receiptRow = (row: Row | undefined): Receipt | null => row ? { result: row.result, receipt: row.receipt } : null;
const readSql = `SELECT result, receipt FROM ${table} WHERE event = $1 AND rule_version = $2 AND action = $3`;
const insertSql = `INSERT INTO ${table} (event, rule_version, action, receipt, result)
  VALUES ($1,$2,$3,$4,'would-run') ON CONFLICT (event,rule_version,action) DO NOTHING`;
const effectSql = `INSERT INTO ${effect} (receipt) VALUES ($1)`;
const countSql = `SELECT (SELECT COUNT(*) FROM ${table}) AS claims, (SELECT COUNT(*) FROM ${effect}) AS effects`;
const sqlite = (sql: string) => sql.replace(/\$\d+/g, '?');
const keyOf = (k: ShadowKey): [number, number, ShadowKey['action']] => {
  const {event, ruleVersion, action} = k;
  if (![event, ruleVersion].every(n => Number.isInteger(n) && n > 0 && n <= 2147483647)
      || (action !== 'record-shadow' && action !== 'record-shadow-alt')) throw new Error('invalid shadow key');
  return [event, ruleVersion, action];
};
const nextReceipt = () => randomBytes(32).toString('hex');
const interrupt = (enabled?: boolean) => { if (enabled) throw new Error('shadow rehearsal interruption'); };
const ensureReceipt = (receipt: Receipt | null) => {
  if (!receipt) throw new Error('shadow receipt must exist inside the claim transaction');
  return receipt;
};

export async function createRehearsal({ mode, path, postgresUrl }: { mode: string; path: string; postgresUrl?: string }) {
  if (mode === 'sqlite') {
    const filename = join(path, 'shadow.sqlite');
    const prepare = new Database(filename);
    try {
      prepare.pragma('journal_mode = WAL');
      prepare.exec(schemaSql);
    } finally { prepare.close(); }
    return {
      cleanup: async () => {},
      connect: async () => {
        const db = new Database(filename, { fileMustExist: true, timeout: 5000 });
        db.pragma('foreign_keys = ON');
        db.pragma('synchronous = FULL');
        const get = (key: ShadowKey) => receiptRow(db.prepare(sqlite(readSql)).get(...keyOf(key)) as Row | undefined);
        const write = db.transaction((key: ShadowKey, interruptAfterClaim?: boolean) => {
          const params = keyOf(key);
          const token = nextReceipt();
          const {changes} = db.prepare(sqlite(insertSql)).run(...params, token);
          if (changes) {
            interrupt(interruptAfterClaim);
            db.prepare(sqlite(effectSql)).run(token);
          }
          return ensureReceipt(get(key));
        });
        return {
          read: async (key: ShadowKey) => get(key),
          claim: async (key: ShadowKey, options?: { interruptAfterClaim?: boolean }) => write.immediate(key, options?.interruptAfterClaim),
          counts: async () => db.prepare(countSql).get(),
          close: async () => { db.close(); },
        };
      },
    };
  }

  if (mode !== 'postgresql' || !postgresUrl) throw new Error('PostgreSQL rehearsal requires the disposable POSTGRES_TEST_URL');
  const url = new URL(postgresUrl);
  if (!['postgres:', 'postgresql:'].includes(url.protocol)
      || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.search || url.hash || url.username !== 'madar_compatibility'
      || url.pathname !== '/madar_compatibility') {
    throw new Error('PostgreSQL rehearsal requires the loopback madar_compatibility fixture role and database');
  }
  const clientOptions = { connectionString: postgresUrl, connectionTimeoutMillis: 5_000, statement_timeout: 5_000 };
  const schema = `madar_shadow_${randomBytes(12).toString('hex')}`;
  const admin = new Client(clientOptions);
  await admin.connect();
  try {
    await admin.query('BEGIN');
    await admin.query(`CREATE SCHEMA ${schema}`);
    await admin.query(`SET LOCAL search_path TO ${schema}`);
    await admin.query(schemaSql);
    await admin.query('COMMIT');
  } catch (error) {
    await admin.end();
    throw error;
  }
  return {
    cleanup: async () => { try { await admin.query(`DROP SCHEMA ${schema} CASCADE`); } finally { await admin.end(); } },
    connect: async () => {
      const client = new Client(clientOptions);
      await client.connect();
      try { await client.query(`SET search_path TO ${schema}`); }
      catch (error) { await client.end(); throw error; }
      const get = async (key: ShadowKey) => receiptRow((await client.query<Row>(readSql, keyOf(key))).rows[0]);
      return {
        read: get,
        claim: async (key: ShadowKey, options?: { interruptAfterClaim?: boolean }) => {
          const params = keyOf(key);
          await client.query('BEGIN ISOLATION LEVEL READ COMMITTED');
          try {
            const token = nextReceipt();
            if ((await client.query(insertSql, [...params, token])).rowCount) {
              interrupt(options?.interruptAfterClaim);
              await client.query(effectSql, [token]);
            }
            const row = ensureReceipt(await get(key));
            await client.query('COMMIT');
            return row;
          } catch (error) { await client.query('ROLLBACK'); throw error; }
        },
        counts: async () => {
          const {rows: [{claims, effects}]} = await client.query(countSql);
          return { claims: Number(claims), effects: Number(effects) };
        },
        close: async () => { await client.end(); },
      };
    },
  };
}
