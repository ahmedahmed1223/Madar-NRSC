import { createHash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import type { AsyncReadSession } from './postgres/readPool';

// Derived search indexes and per-engine migration ledgers are built on the destination.
const TABLE_KEYS = {
  meta: ['key'],
  entities: ['collection', 'id'],
  user_credentials: ['user_id'],
  sessions: ['id'],
  uploads: ['id'],
  entity_history: ['collection', 'entity_id', 'version'],
  push_subscriptions: ['endpoint'],
  push_digest_queue: ['user_id', 'notice_id'],
  upload_copies: ['upload_id', 'target'],
  share_index: ['path'],
  share_fetches: ['upload_id'],
  work_reminders: ['collection', 'entity_id', 'slot', 'kind'],
  work_uploads: ['id'],
  task_blocked_ledger: ['version'],
  ai_usage_request_scopes: ['request_id'],
  ai_usage_attempt_facts: ['attempt_id'],
} as const;

export const TRANSFER_TABLES = Object.keys(TABLE_KEYS) as (keyof typeof TABLE_KEYS)[];

type Engine = 'sqlite' | 'postgresql';
type Row = Record<string, string | number | null | Uint8Array>;
type TransferTable = keyof typeof TABLE_KEYS;

export interface TransferStore {
  prepare(sql: string): { all(...parameters: unknown[]): unknown[]; run(...parameters: unknown[]): unknown };
  transaction<R>(callback: () => R): () => R;
}

export interface TransferEvidence {
  tables: { name: TransferTable; rows: number; sha256: string }[];
}

const PAGE_SIZE = 128;
const identifier = (name: string) => `"${name.replaceAll('"', '""')}"`;

function keyOrder(table: TransferTable, engine: Engine) {
  return TABLE_KEYS[table].map(key => key === 'version' ? identifier(key)
    : `${identifier(key)} COLLATE ${engine === 'postgresql' ? '"C"' : 'BINARY'}`).join(', ');
}

function* tablePages(store: TransferStore, engine: Engine, table: TransferTable) {
  const keys = TABLE_KEYS[table];
  const order = keyOrder(table, engine);
  let previous: Row | undefined;
  for (;;) {
    const after = previous ? `WHERE (${order}) > (${keys.map(() => '?').join(', ')})` : '';
    const rows = store.prepare(`SELECT * FROM ${identifier(table)} ${after} ORDER BY ${order} LIMIT ${PAGE_SIZE}`)
      .all(...(previous ? keys.map(key => previous![key]) : [])) as Row[];
    if (!rows.length) return;
    removeGeneratedColumns(table, rows);
    yield rows;
    if (rows.length < PAGE_SIZE) return;
    previous = rows[rows.length - 1];
  }
}

/** JSONB changes whitespace/key order; integrity compares parsed payloads recursively. */
function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson);
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonicalJson(item)]));
  return value;
}

function removeGeneratedColumns(table: TransferTable, rows: Row[]) {
  if (table === 'entities') for (const row of rows) delete row.deleted_at;
}

function tableMeasurement(table: TransferTable) {
  const checksum = createHash('sha256');
  let rows = 0;
  return {
    include(page: Row[]) {
      for (const row of page) {
        const values = Object.keys(row).sort().map(key => {
          const raw = row[key];
          const value = key === 'data' && (table === 'entities' || table === 'entity_history') && typeof raw === 'string' ? canonicalJson(JSON.parse(raw)) : raw;
          return [key, value instanceof Uint8Array ? { bytes: Buffer.from(value).toString('base64') } : value];
        });
        checksum.update(JSON.stringify(values) + '\n');
      }
      rows += page.length;
    },
    evidence: () => ({ name: table, rows, sha256: checksum.digest('hex') }),
  };
}

function measureTable(store: TransferStore, engine: Engine, table: TransferTable, copy?: (rows: Row[]) => void) {
  const measurement = tableMeasurement(table);
  for (const page of tablePages(store, engine, table)) {
    measurement.include(page);
    copy?.(page);
  }
  return measurement.evidence();
}

function verifyTable(original: TransferEvidence['tables'][number], imported: TransferEvidence['tables'][number]) {
  if (original.rows !== imported.rows || original.sha256 !== imported.sha256) {
    throw new Error(`Database transfer verification failed for ${original.name}`);
  }
}

function insertPage(store: TransferStore, table: TransferTable, rows: Row[]) {
  const columns = Object.keys(rows[0]);
  const tuple = `(${columns.map(() => '?').join(', ')})`;
  store.prepare(`INSERT INTO ${identifier(table)} (${columns.map(identifier).join(', ')}) VALUES ${rows.map(() => tuple).join(', ')}`)
    .run(...rows.flatMap(row => columns.map(column => row[column])));
}

/** The caller owns the destination and must have stopped the source's writers. */
export function transferDatabase(source: TransferStore, sourceEngine: Engine, destination: TransferStore, destinationEngine: Engine,
  selectedTables: readonly TransferTable[] = TRANSFER_TABLES): TransferEvidence {
  if (source === destination) throw new Error('The source and destination of a database transfer must differ');
  return source.transaction(() => destination.transaction(() => {
    for (const table of [...selectedTables].reverse()) destination.prepare(`DELETE FROM ${identifier(table)}`).run();
    const tables = selectedTables.map(table => {
      const original = measureTable(source, sourceEngine, table, rows => insertPage(destination, table, rows));
      const imported = measureTable(destination, destinationEngine, table);
      verifyTable(original, imported);
      return imported;
    });
    return { tables };
  })())();
}

/** The source holds one repeatable-read snapshot. The destination is a private, disposable file. */
export async function streamPostgresSnapshot(source: AsyncReadSession, destination: TransferStore,
  tables: readonly TransferTable[] = TRANSFER_TABLES): Promise<void> {
  destination.transaction(() => {
    for (const table of [...tables].reverse()) destination.prepare(`DELETE FROM ${identifier(table)}`).run();
  })();

  const originals: TransferEvidence['tables'] = [];
  for (const table of tables) {
    const measurement = tableMeasurement(table);
    await source.all(`DECLARE madar_backup NO SCROLL CURSOR FOR
      SELECT * FROM ${identifier(table)} ORDER BY ${keyOrder(table, 'postgresql')}`);
    for (;;) {
      const page = await source.all<Row>('FETCH FORWARD 32 FROM madar_backup');
      if (!page.length) break;
      removeGeneratedColumns(table, page);
      measurement.include(page);
      insertPage(destination, table, page);
    }
    await source.all('CLOSE madar_backup');
    originals.push(measurement.evidence());
  }

  for (const original of originals) {
    const measurement = tableMeasurement(original.name);
    for (const page of tablePages(destination, 'sqlite', original.name)) {
      source.checkpoint?.();
      measurement.include(page);
      await setImmediate();
    }
    verifyTable(original, measurement.evidence());
  }
}
