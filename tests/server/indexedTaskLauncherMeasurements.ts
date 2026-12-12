import { channel } from 'node:diagnostics_channel';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { Client } from 'pg';
import { assignedTaskSearchCandidateDDL, assignedTaskSearchIndexName } from '../../src/server/postgres/assignedTaskSearchCandidate';

export type SaveStamp = { phase: string; start: number; sentAt: number; end: number };
const p95 = (samples: number[]) => samples.slice().sort((a,b) => a-b)[Math.ceil(samples.length * .95)-1];

// One outstanding write per phase in the isolated driver. Use the process-wide
// monotonic clock, never payloads, cookies or account identifiers.
export function measureSaveIngress() {
  const times: {start: number; end?: number}[] = [];
  const events = channel('http.server.request.start');
  const onStart = (event: unknown) => {
    const {request, response} = event as {request: IncomingMessage; response: ServerResponse};
    if (request.url !== '/api/v1/data/sync' || request.method !== 'POST') return;
    const slot = times.push({start: performance.now()}) - 1;
    response.once('finish', () => { times[slot].end = performance.now(); });
  };
  events.subscribe(onStart);
  return {
    stop: () => events.unsubscribe(onStart),
    summarize(stamps: SaveStamp[]) {
      if (stamps.length !== times.length) throw new Error('Unpaired save measurements');
      const pairs = stamps.map((stamp, i) => {
        const {start,end} = times[i];
        if (end === undefined || start < stamp.start || end < start) throw new Error('Invalid save timestamps');
        return {phase: stamp.phase, before: start-stamp.start, dispatch: stamp.sentAt-stamp.start,
          transit: start-stamp.sentAt, server: end-start, finishOffset: stamp.end-end};
      });
      return Object.fromEntries(['save-only','incumbent','indexed','separate-control','separate-mixed'].map(phase => {
        const records = pairs.filter(record => record.phase === phase);
        if (!records.length) throw new Error('Missing write phase');
        return [phase, {n: records.length, beforeRequestP95: p95(records.map(s=>s.before)),
          clientDispatchP95: p95(records.map(s=>s.dispatch)), dispatchToIngressP95: p95(records.map(s=>s.transit)),
          serverP95: p95(records.map(s=>s.server)), clientEndMinusFinishP95: p95(records.map(s=>s.finishOffset))}];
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
