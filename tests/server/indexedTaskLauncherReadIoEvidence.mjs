const WAL = ['wal_records', 'wal_fpi', 'wal_bytes', 'wal_fpi_bytes', 'wal_buffers_full'];
const IO = ['reads', 'read_bytes', 'read_time', 'writes', 'write_bytes', 'write_time', 'fsyncs', 'fsync_time', 'hits'];
const invalid = reason => ({ complete: false, reason });
const sameSet = (a,b) => a.length === b.length && a.every(value=>b.includes(value)) && new Set(a).size===a.length && new Set(b).size===b.length;
function delta(before, after, keys, nullable = false) {
  if (!before || !after || !Object.hasOwn(before,'stats_reset') || !Object.hasOwn(after,'stats_reset') ||
      (before.stats_reset!==null&&typeof before.stats_reset!=='string') || before.stats_reset !== after.stats_reset) return;
  const result={};
  for(const key of keys) {
    const a=before[key], b=after[key];
    if(nullable && a===null && b===null) {result[key]=null;continue;}
    if(typeof a!=='number'||typeof b!=='number'||!Number.isFinite(a)||!Number.isFinite(b)||a<0||b<a) return;
    result[key]=b-a;
  }
  return result;
}
export function compareReadBoundaries(before, after, name) {
  if (!before || !after || !Array.isArray(before.pids) || !Array.isArray(after.pids) ||
      !Array.isArray(before.rows) || !Array.isArray(after.rows) || !before.pids.length ||
      !sameSet(before.pids,after.pids) || !sameSet(before.pids,before.rows.map(row=>row.pid)) ||
      !sameSet(after.pids,after.rows.map(row=>row.pid))) return invalid('reader PID set changed or incomplete');
  const backends=[];
  for(const a of before.rows) {
    const b=after.rows.find(row=>row.pid===a.pid);
    if(!Number.isInteger(a.pid)||a.pid<=0||!a.backend_start||a.backend_start!==b?.backend_start||
       a.application_name!==name||b.application_name!==name||a.state!=='idle'||b.state!=='idle') return invalid('backend identity/state changed');
    const wal=delta(a.wal,b.wal,WAL);
    if(!wal) return invalid('WAL counters missing/reset/regressed');
    if(!Array.isArray(a.io)||!Array.isArray(b.io)||!a.io.length) return invalid('I/O counters missing');
    const key=row=>row.object+':'+row.context;
    if(!sameSet(a.io.map(key),b.io.map(key))) return invalid('I/O counter dimensions changed');
    const io=[];
    for(const prior of a.io) {
      const counters=delta(prior,b.io.find(row=>key(row)===key(prior)),IO,true);
      if(!counters) return invalid('I/O counters missing/reset/regressed');
      io.push({object:prior.object,context:prior.context,...counters});
    }
    backends.push({pid:a.pid,backend_start:a.backend_start,wal,io});
  }
  return {complete:true,backends};
}
