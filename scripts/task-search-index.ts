import { Client } from 'pg';
import { loadConfig } from '../src/server/config';
import { readDatabaseEngineState } from '../src/server/databaseEngineState';
import {
  assignedTaskSearchCandidateDDL, assignedTaskSearchIndexFingerprint, assignedTaskSearchIndexName,
  assignedTaskSearchReplacementIndexName, postgres19IndexDefinitionSha256,
} from '../src/server/postgres/assignedTaskSearchCandidate';
import { POSTGRES_SCHEMA_VERSION } from '../src/server/postgres/schema';

// Only constant messages cross this boundary. Driver errors may include connection details or task data.
class Refusal extends Error {}

function configuration() {
  const { DATA_DIR, DATABASE_ENGINE, POSTGRES_SCHEMA, POSTGRES_URL } = process.env;
  try {
    const config = loadConfig({ DATA_DIR, DATABASE_ENGINE, POSTGRES_SCHEMA, POSTGRES_URL });
    const connectionString = config.database.postgresUrl;
    if (!connectionString) throw new Refusal('invalid-postgres-config');
    const url = new URL(connectionString);
    const databaseName = decodeURIComponent(url.pathname.slice(1));
    if (!url.hostname || !databaseName.trim() || databaseName.includes('/') || url.hash ||
        [...url.searchParams.keys()].some(key => !['sslmode', 'ssl', 'sslrootcert', 'sslcert', 'sslkey', 'uselibpqcompat', 'application_name'].includes(key))) {
      throw new Error();
    }
    return { dataDir: config.dataDir, database: config.database, connectionString, databaseName };
  } catch { throw new Refusal('invalid-postgres-config'); }
}

function activeDatabase(config: ReturnType<typeof configuration>) {
  // A completed engine switch can select a generated schema instead of POSTGRES_SCHEMA.
  const state = readDatabaseEngineState(config.dataDir, config.database);
  if (state.pending || !state.activeId?.trim() || state.active.engine !== 'postgresql' ||
      /^(pg_|information_schema$)/.test(state.active.schema)) throw new Refusal('inactive-database');
  return { schema: state.active.schema, id: state.activeId };
}

async function checkTarget(client: Client, databaseName: string, schema: string, id: string) {
  const { rows: [target] } = await client.query(`
    SELECT current_setting('server_version_num')::int / 10000 AS major,
      current_database() = $1 AND current_schema() = $2 AS matched`, [databaseName, schema]);
  if (target.major !== 19) throw new Refusal('requires-postgresql-19');
  if (!target.matched) throw new Refusal('database-mismatch');
  const { rows: [identity] } = await client.query(`
    SELECT EXISTS (SELECT 1 FROM meta WHERE key='db_id' AND value=$1)
      AND (SELECT count(*)=$2 AND min(version)=1 AND max(version)=$2 FROM schema_migrations)
      AND EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
        WHERE n.nspname=current_schema() AND c.relname='entities' AND c.relkind='r') AS matched`, [id, POSTGRES_SCHEMA_VERSION]);
  if (!identity.matched) throw new Refusal('database-mismatch');
}

async function ready(client: Client) {
  // Include collisions on other tables, invalid builds and non-index objects, even during rollover.
  const { rows } = await client.query(`
    SELECT c.relname AS name, pg_get_indexdef(i.indexrelid) AS definition,
      i.indrelid='entities'::regclass AND i.indisready AND i.indisvalid AND i.indislive AS valid,
      format('%I.entities', n.nspname) AS relation
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_index i ON i.indexrelid=c.oid
    WHERE n.nspname=current_schema() AND c.relname IN ($1, $2)`,
  [assignedTaskSearchIndexName, assignedTaskSearchReplacementIndexName]);
  for (const row of rows) {
    if (!row.valid || !row.definition ||
        assignedTaskSearchIndexFingerprint(row.definition, row.relation, row.name) !== postgres19IndexDefinitionSha256) {
      throw new Refusal('index-conflict');
    }
  }
  return rows.length > 0;
}

async function run([command, ...extra]: string[]) {
  if (extra.length || (command !== 'status' && command !== 'install')) {
    throw new Refusal('usage: task-search-index.cjs status|install');
  }
  const config = configuration();
  const { schema, id } = activeDatabase(config);
  const client = new Client({ connectionString: config.connectionString, connectionTimeoutMillis: 5_000 });
  client.on('error', () => { /* Never emit a raw driver error from an idle connection. */ });
  try {
    await client.connect();
    await client.query(`SELECT pg_catalog.set_config('search_path', pg_catalog.quote_ident($1), false),
      pg_catalog.set_config('lock_timeout', '5000', false),
      pg_catalog.set_config('statement_timeout', '900000', false)`, [schema]);
    const verify = async () => {
      const active = activeDatabase(config);
      if (active.schema !== schema || active.id !== id) throw new Refusal('database-mismatch');
      await checkTarget(client, config.databaseName, schema, id);
    };
    await verify();
    if (command === 'install') {
      const { rows: [lock] } = await client.query(`SELECT pg_try_advisory_lock(hashtext(current_database()),
        hashtext('madar-task-index:' || $1::text)) AS acquired`, [schema]);
      if (!lock.acquired) throw new Refusal('index-busy');
    }
    if (await ready(client)) return 'ready';
    if (command === 'status') return 'missing';

    // Separate statement on the same session, outside a transaction. Never repair or drop an unknown index.
    await client.query(assignedTaskSearchCandidateDDL(true));
    await verify();
    if (!await ready(client)) throw new Refusal('index-conflict');
    return 'installed';
  } finally {
    await client.end(); // Releases the session advisory lock, including on failed concurrent builds.
  }
}

run(process.argv.slice(2)).then(result => console.log(result), error => {
  const code = (error as { code?: string })?.code;
  console.error(error instanceof Refusal ? error.message :
    code === '55P03' ? 'index-busy' : code === '57014' ? 'index-timeout' : 'index-check-or-install-failed');
  process.exitCode = 1;
});
