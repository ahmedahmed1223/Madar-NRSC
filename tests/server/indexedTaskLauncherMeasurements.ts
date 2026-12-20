import { channel } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Client } from 'pg';
import type { NewsroomDatabase } from '../../src/server/db';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';

export type SaveStamp = { phase: string; start: number; sentAt: number; end: number };
const p95 = (samples: number[]) => samples.slice().sort((a,b) => a-b)[Math.ceil(samples.length * .95)-1];

type SaveBreakdown = {
  phase: string;
  client: number;
  server: number;
  before: number;
  admission: number;
  business: number;
  response: number;
  httpReaders: number;
  pendingSearch: boolean;
};

// Separate percentiles can come from unrelated requests. Keep the timings
// together for the slow end-to-end saves in each disposable test phase.
export function slowSaveBreakdown(records: SaveBreakdown[], phase: string, limit = 5) {
  return records.filter(record => record.phase === phase)
    .map(({ client, server, before, admission, business, response, httpReaders, pendingSearch }, i) => ({
      round: i + 1, client, server, before, admission, business, response, httpReaders, pendingSearch,
    }))
    .sort((a, b) => b.client - a.client || a.round - b.round)
    .slice(0, limit)
    .map(({ client, server, before, admission, business, response, ...rest }) => {
      const ms = (value: number) => Math.round(100 * value) / 100;
      return { ...rest, client: ms(client), server: ms(server), before: ms(before), admission: ms(admission),
        business: ms(business), response: ms(response) };
    });
}

// One outstanding write per phase in the isolated driver. Use the process-wide
// monotonic clock, never payloads, cookies or account identifiers.
export function measureSaveIngress(db: NewsroomDatabase) {
  type Phase = {start: number; writer?: number; written?: number; end?: number; pendingSearch: boolean; httpReaders: number};
  let httpReaders = 0;
  const times: Phase[] = [];
  // This fixture has a single outstanding writer, separately from the
  // read-only search pool. Only timings cross the observation boundary.
  // Include checkout and drain in the observation, so a zero count rules
  // out even a queued indexed read during this server-side save.
  let pending = 0;
  let readAttempts = 0;
  const begin = () => {
    pending++;
    readAttempts++;
    const last = times.at(-1);
    if (last && last.end === undefined) last.pendingSearch = true;
  };
  const endRead = () => { pending--; };
  const authenticate = db.authenticateIndexedTaskSearch;
  db.authenticateIndexedTaskSearch = (...args) => {
    begin();
    const result = authenticate.apply(db,args);
    void result.then(endRead,endRead);
    return result;
  };
  const source = db.indexedTaskLauncherSource;
  db.indexedTaskLauncherSource = () => {
    const instance = source.call(db);
    if (!instance) return;
    return { ...instance, readBefore(read, deadline, admit) {
      begin();
      const work = instance.readBefore(read, deadline, admit);
      void work.drained.then(endRead,endRead);
      return work;
    } };
  };
  const dispatch = db.dispatchBusiness;
  db.dispatchBusiness = async request => {
    const timing = times.at(-1);
    if (!timing || timing.writer !== undefined) throw new Error('Unpaired business dispatch');
    timing.writer = performance.now();
    try { return await dispatch.call(db,request); }
    finally { timing.written = performance.now(); }
  };
  const events = channel('http.server.request.start');
  const onStart = (event: unknown) => {
    const {request, response} = event as {request: IncomingMessage; response: ServerResponse};
    if (request.url === '/api/v1/data/task-launcher-search' && request.method === 'POST') {
      httpReaders++;
      let done = false;
      const finish = () => { if (!done) httpReaders--; done = true; };
      response.once('finish', finish);
      response.once('close', finish);
      return;
    }
    if (request.url !== '/api/v1/data/sync' || request.method !== 'POST') return;
    const slot = times.push({start: performance.now(), pendingSearch: pending > 0, httpReaders}) - 1;
    response.once('finish', () => { times[slot].end = performance.now(); });
  };
  events.subscribe(onStart);
  return {
    stop: () => {
      events.unsubscribe(onStart);
      db.dispatchBusiness = dispatch;
      db.authenticateIndexedTaskSearch = authenticate;
      db.indexedTaskLauncherSource = source;
    },
    summarize(stamps: SaveStamp[]) {
      if (!readAttempts) throw new Error('Indexed reads were not observed');
      if (stamps.length !== times.length) throw new Error('Unpaired save measurements');
      const pairs = stamps.map((stamp, i) => {
        const {start,writer,written,end} = times[i];
        if (writer === undefined || written === undefined || writer < start || written < writer)
          throw new Error('Invalid business dispatch timestamps');
        if (end === undefined || start < stamp.start || end < start) throw new Error('Invalid save timestamps');
        return {phase: stamp.phase, httpReaders: times[i].httpReaders, pendingSearch: times[i].pendingSearch, before: start-stamp.start, dispatch: stamp.sentAt-stamp.start,
          transit: start-stamp.sentAt, client: stamp.end-stamp.start, server: end-start,
          admission: writer-start, business: written-writer, response: end-written, finishOffset: stamp.end-end};
      });
      return Object.fromEntries(['save-only','incumbent','indexed','separate-control','separate-mixed'].map(phase => {
        const records = pairs.filter(record => record.phase === phase);
        if (!records.length) throw new Error('Missing write phase');
        return [phase, {n: records.length, slowSaves: slowSaveBreakdown(pairs, phase), overlappingSaves: records.filter(s=>s.pendingSearch).length,
          minReadersAtIngress: Math.min(...records.map(s => s.httpReaders)),
          fullBursts: records.filter(s => s.httpReaders === 50).length,
          beforeRequestP95: p95(records.map(s=>s.before)),
          clientDispatchP95: p95(records.map(s=>s.dispatch)), dispatchToIngressP95: p95(records.map(s=>s.transit)),
          admissionP95: p95(records.map(s=>s.admission)), businessP95: p95(records.map(s=>s.business)),
          responseP95: p95(records.map(s=>s.response)), serverP95: p95(records.map(s=>s.server)), clientEndMinusFinishP95: p95(records.map(s=>s.finishOffset))}];
      }));
    },
  };
}

// Runs only on the disposable rehearsal schema after both seek indexes have
// been retired. Keep the same HTTP server and balance build order over time.
export async function compareIndexWrites(sql: Client, baseUrl: string, writer: string) {
  const current = await sql.query('SELECT current_schema() AS name');
  if (!/^madar_test_[a-f0-9]{12}$/.test(current.rows[0].name) || new URL(baseUrl).hostname !== '127.0.0.1')
    throw new Error('Expected isolated rehearsal');
  const absent: number[] = [], present: number[] = [];
  let built = false;
  for (const [block, enabled] of [false,true,true,false,true,false,false,true].entries()) {
    if (enabled !== built) {
      await sql.query(built ? 'DROP INDEX ' + assignedTaskSearchIndexName : assignedTaskSearchCandidateDDL(true));
      built = enabled;
    }
    for (let i = 0; i < 60; i++) {
      const id = 'index-ab-' + block + '-' + i;
      const start = performance.now();
      const response = await fetch(baseUrl + '/api/v1/data/sync', {
        method: 'POST', headers: { 'X-NRCS-Client': 'web', 'Content-Type': 'application/json', Cookie: writer },
        body: JSON.stringify({ops:[{c:'tasks', id, op:'upsert', d:{
          id, title:'تكليف اختبار الحفظ', stationId:'gaza', status:'TODO', priority:'NORMAL',
        }}]}),
      });
      const body = await response.json();
      if (response.status !== 200 || !body.results?.[0]?.ok) throw new Error('Index control write failed');
      if (i >= 10) (enabled ? present : absent).push(performance.now()-start);
    }
  }
  const saved = await sql.query("SELECT count(*)::int AS n FROM entities WHERE collection='tasks' AND deleted=0 AND id LIKE 'index-ab-%'");
  if (saved.rows[0].n !== 480) throw new Error('Missing index control writes');
  return { writes: saved.rows[0].n, measuredPerArm: absent.length, absentP95: p95(absent),
    presentP95: p95(present), maintenancePercent: 100 * (p95(present)/p95(absent)-1) };
}
