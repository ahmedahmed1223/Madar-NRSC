import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import Database from 'better-sqlite3';
import { streamPostgresSnapshot } from './databaseTransfer';
import type { AsyncReadSession } from './postgres/readPool';
import { openSqliteDatabase } from './sqliteDatabase';

const exposedTables = ['entities', 'uploads', 'entity_history', 'upload_copies', 'share_index', 'share_fetches', 'work_reminders', 'work_uploads'] as const;
type SqlResult = { columns: string[]; values: unknown[][]; rowCount: number; executionTimeMs: number; truncated: boolean };
type ConsoleInput = { driver: string; file: string; sourceFile?: string; query: string; maxRows: number; tables: readonly string[] };

async function runConsoleProcess() {
  let input = '';
  for await (const chunk of process.stdin) input += chunk;
  const task = JSON.parse(input) as ConsoleInput;
  const Sqlite: typeof Database = require(task.driver);
  const database = new Sqlite(task.file, { readonly: !task.sourceFile });
  try {
    database.pragma('hard_heap_limit = 67108864');
    database.pragma('cache_size = -4096');
    database.pragma('temp_store = FILE');
    database.pragma('busy_timeout = 2500');
    if (task.sourceFile) {
      database.prepare('ATTACH DATABASE ? AS source').run(task.sourceFile);
      database.transaction(() => {
        for (const table of task.tables) database.exec(`CREATE TABLE "${table}" AS SELECT * FROM source."${table}"`);
      })();
      database.exec('DETACH DATABASE source');
    }
    database.pragma('query_only = ON');
    const statement = database.prepare(task.query);
    if (!statement.readonly || !statement.reader) throw new Error('وحدة الاستعلام للقراءة فقط: يُسمح بجمل SELECT فقط');

    const columns = statement.columns().map(column => column.name);
    let size = 0;
    let truncated = false;
    const values: unknown[][] = [];
    statement.raw(true);
    for (const row of statement.iterate() as Iterable<unknown[]>) {
      // Keep the serialized result bounded even when a selected cell is a large BLOB.
      size += row.reduce<number>((total, value) => total +
        (Buffer.isBuffer(value) ? value.byteLength * 5 : typeof value === 'string' ? Buffer.byteLength(value) * 2 : 32), 0);
      if (size > 768 * 1024 || values.length >= task.maxRows) {
        truncated = true;
        break;
      }
      values.push(row);
    }
    process.stdout.write(JSON.stringify({ columns, values, rowCount: values.length, truncated }));
  } finally {
    database.close();
  }
}

const script = `const __name = value => value; (${runConsoleProcess.toString()})().catch(error => {
  process.stdout.write(JSON.stringify({ error: String(error.message).slice(0, 300) }));
});`;

function executeConsole(input: ConsoleInput): Promise<Omit<SqlResult, 'executionTimeMs'>> {
  return new Promise((resolve, reject) => {
    const child = execFile(process.execPath, ['--input-type=commonjs', '-e', script], {
      timeout: 10_000, maxBuffer: 2 * 1024 * 1024, killSignal: 'SIGKILL', windowsHide: true,
    }, (error, output) => {
      if (error) return reject(new Error('تجاوز الاستعلام حد الوقت أو الذاكرة المسموح'));
      try {
        const result = JSON.parse(output) as Omit<SqlResult, 'executionTimeMs'> & { error?: string };
        if (result.error) return reject(new Error(result.error));
        resolve(result);
      } catch { reject(new Error('تعذر إكمال الاستعلام')); }
    });
    child.stdin?.on('error', () => { /* The exit callback reports a failed subprocess. */ });
    child.stdin?.end(JSON.stringify(input));
  });
}

/** User SQL runs in a killable process against a private file with only approved tables. */
export async function readConsoleQuery(file: string, sql: string, maxRows: number, source: string |
  ((copy: (session: AsyncReadSession) => Promise<void>) => Promise<void>)): Promise<SqlResult> {
  const started = Date.now();
  const query = sql.trim();
  if (query.length > 10_000) throw new Error('الاستعلام أطول من الحد المسموح (10,000 حرف)');
  if (!/^(SELECT|WITH)\b/i.test(query)) throw new Error('وحدة الاستعلام للقراءة فقط: يُسمح بجمل SELECT فقط');
  if (/\bRECURSIVE\b/i.test(query)) throw new Error('وحدة الاستعلام لا تسمح بالاستعلامات التكرارية (WITH RECURSIVE)');
  const rowCap = Math.min(Math.max(1, Number.isFinite(maxRows) ? Math.floor(maxRows) : 100), 1000);
  if (typeof source !== 'string') {
    const database = new Database(file);
    const schema = openSqliteDatabase(':memory:', false);
    try {
      const definition = schema.prepare("SELECT sql FROM sqlite_schema WHERE type = 'table' AND name = ?").pluck();
      for (const table of exposedTables) database.exec(definition.get(table) as string);
      await source(session => streamPostgresSnapshot(session, database, exposedTables));
    } finally { schema.close(); database.close(); }
  }
  const requireHere = createRequire(path.resolve('package.json'));
  const result = await executeConsole({ driver: requireHere.resolve('better-sqlite3'), file,
    sourceFile: typeof source === 'string' ? source : undefined, query, maxRows: rowCap, tables: exposedTables });
  return { ...result, executionTimeMs: Date.now() - started };
}
