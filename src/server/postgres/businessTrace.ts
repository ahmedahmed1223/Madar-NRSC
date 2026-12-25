import { createHash } from 'node:crypto';

export const businessTraceChannel = 'madar.test.business-trace';
export type PgSpanWindow = { backendPid: number; backendStartEpochMs?: number; startedEpochMs: number; endedEpochMs: number };
type DbSpan = { operation: string; fingerprint: string; rpcMs: number; pgMs: number; window?: PgSpanWindow };
export type BusinessWorkerTrace = { receivedAt: number; completedAt: number; spans: DbSpan[]; cpuUserMs?: number; cpuSystemMs?: number };

export function businessTraceEnabled(schema: string, connectionString: string) {
  if (process.env.NODE_ENV !== 'test' || process.env.GITHUB_ACTIONS !== 'true' || process.env.MADAR_SEARCH_BUSINESS_TRACE !== '1' ||
      !/^madar_test_[a-f0-9]{12}$/.test(schema)) return false;
  try { const target=new URL(connectionString); return target.hostname === '127.0.0.1' && target.pathname === '/madar_search'; }
  catch { return false; }
}

/** Extra role tag for the disposable diagnostics branch alone. */
export function indexedReadDiagnosticName(schema: string, connectionString: string, indexed: boolean) {
  if (!indexed || process.env.GITHUB_ACTIONS !== 'true' || process.env.MADAR_SEARCH_READ_IO_TRACE !== '1' ||
      !businessTraceEnabled(schema, connectionString)) return undefined;
  return new URL(connectionString).pathname === '/madar_search' ? 'madar-nrcs-indexed:' + schema : undefined;
}

// One outstanding business transaction in this worker. Nothing is captured unless
// the disposable fixture explicitly starts tracing, and no SQL/values are emitted.
let spans: DbSpan[] | undefined;
export function beginDbTrace() { spans = []; }
export function dbTraceActive() { return spans !== undefined; }
export function recordDbTrace(text: string, rpcMs: number, pgMs: number, window?: PgSpanWindow) {
  if (!spans) return;
  const token = text.trim().split(/\s+/, 1)[0]?.toUpperCase();
  const operation = ['BEGIN', 'COMMIT', 'ROLLBACK', 'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'WITH', 'SAVEPOINT', 'RELEASE'].includes(token)
    ? token : 'OTHER';
  spans.push({ operation, fingerprint: createHash('sha256').update(text).digest('hex').slice(0, 12), rpcMs, pgMs, ...(window ? { window } : {}) });
}
export function endDbTrace() {
  const result = spans ?? [];
  spans = undefined;
  return result;
}
export function summarizeBusinessTrace(queuedAt: number, sentAt: number, receivedAt: number, worker: BusinessWorkerTrace) {
  const sum = (key: 'rpcMs' | 'pgMs', items = worker.spans) => items.reduce((total, item) => total + item[key], 0);
  const commit = worker.spans.filter(span => span.operation === 'COMMIT');
  return {
    queueMs: sentAt - queuedAt, dispatchMs: worker.receivedAt - sentAt,
    executeMs: worker.completedAt - worker.receivedAt, replyMs: receivedAt - worker.completedAt,
    rpcMs: sum('rpcMs'), pgMs: sum('pgMs'), commitRpcMs: sum('rpcMs', commit), commitPgMs: sum('pgMs', commit),
    cpuUserMs: worker.cpuUserMs, cpuSystemMs: worker.cpuSystemMs, spans: worker.spans,
  };
}
export type BusinessTrace = ReturnType<typeof summarizeBusinessTrace>;

// Diagnostic aggregate only, no SQL, values, identity, or result content.
const searchStages = new Map<string, number[]>();
export function recordSearchStage(name:string, ms:number) {
  if (!Number.isFinite(ms) || ms < 0) return;
  const list = searchStages.get(name) ?? [];
  list.push(ms); searchStages.set(name,list);
}
export function resetSearchStages() { searchStages.clear(); }
export function summarizeSearchStages() {
  return Object.fromEntries([...searchStages].map(([name,list])=>{
    const sorted=[...list].sort((a,b)=>a-b);
    const p=(x:number)=>sorted[Math.ceil(sorted.length*x)-1];
    return [name,{n:sorted.length,p50:p(.5),p95:p(.95),p99:p(.99),max:sorted.at(-1)}];
  }));
}
