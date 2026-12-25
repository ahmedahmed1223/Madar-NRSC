// Diagnostic only on the ephemeral GitHub PG service. No query/user data exported.
import pg from 'pg';
import { writeFileSync, readFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
const connectionString=process.env.POSTGRES_TEST_URL;
const target=connectionString&&new URL(connectionString);
const output=process.argv[2];
if(process.env.GITHUB_ACTIONS!=='true'||process.env.MADAR_SEARCH_BUSINESS_TRACE!=='1'||
   process.env.MADAR_SEARCH_READ_IO_TRACE!=='1'||!output||target?.hostname!=='127.0.0.1'||target.pathname!=='/madar_search')
  throw new Error('Expected disposable GitHub PostgreSQL service');
const client=new pg.Client({connectionString,application_name:'madar-diagnostic-observer',
  connectionTimeoutMillis:5000,statement_timeout:2000});
let stopped=false;
process.on('SIGTERM',()=>{stopped=true;});
process.on('SIGINT',()=>{stopped=true;});
const epoch=()=>performance.timeOrigin+performance.now();
const targetRoles=`CASE
  WHEN application_name ~ '^madar-nrcs-business:madar_test_[a-f0-9]{12}$' THEN 'business-writer'
  WHEN application_name ~ '^madar-nrcs-indexed:madar_test_[a-f0-9]{12}$' THEN 'indexed-reader'
  WHEN application_name='madar-nrcs' THEN 'canonical-driver'
  WHEN application_name='madar-nrcs-write' THEN 'native-writer'
  WHEN application_name='madar-nrcs-read' THEN 'other-reader'
  WHEN application_name='madar-diagnostic-observer' THEN 'observer'
  ELSE 'other-client' END`;
const tag=`CASE WHEN application_name ~ '^madar-nrcs-(business|indexed):madar_test_[a-f0-9]{12}$' THEN application_name ELSE NULL END`;
const clients=`SELECT pid,backend_start::text as backend_start,(extract(epoch from backend_start)*1000)::double precision AS backend_start_epoch_ms,state,wait_event_type,wait_event,${targetRoles} AS role,${tag} AS application_name
  FROM pg_stat_activity WHERE datname=current_database() AND backend_type='client backend'`;
const samples=[],backendIo=[];
const cpuStarted=process.cpuUsage();
const hostSnapshot=()=>Object.fromEntries(['/proc/pressure/cpu','/proc/pressure/io','/proc/loadavg','/sys/fs/cgroup/cpu.stat','/sys/fs/cgroup/cpu.max'].map(file=>{try{return [file,readFileSync(file,'utf8').trim()];}catch{return [file,null];}}));
let nextIo=0, observedWriters=0,observedReaders=0;
await client.connect();
try {
  const {rows:[settings]}=await client.query("SELECT current_database() AS database,current_setting('server_version_num')::int/10000 AS major,current_setting('track_io_timing') AS io,current_setting('track_wal_io_timing') AS wal,current_setting('fsync') AS fsync,current_setting('full_page_writes') AS full_page_writes,current_setting('synchronous_commit') AS synchronous_commit,current_setting('data_checksums') AS data_checksums,current_setting('wal_compression') AS wal_compression,current_setting('wal_sync_method') AS wal_sync_method");
  if(settings.database!=='madar_search'||settings.major!==19||['io','wal','fsync','full_page_writes','synchronous_commit'].some(key=>settings[key]!=='on'))
    throw new Error('Disposable service timing/durability settings differ from plan');
  writeFileSync(output+'.ready','ready');
  while(!stopped) {
    const startedEpochMs=epoch();
    const {rows}=await client.query(`SELECT *, (extract(epoch from clock_timestamp())*1000)::double precision AS observed_epoch_ms FROM (${clients}) a`);
    const endedEpochMs=epoch();
    observedWriters+=rows.filter(row=>row.role==='business-writer').length;
    observedReaders+=rows.filter(row=>row.role==='indexed-reader').length;
    samples.push({startedEpochMs,endedEpochMs,observations:rows});
    if(endedEpochMs>=nextIo) {
      nextIo=endedEpochMs+1000;
      const ioStart=epoch();
      // Counters are cumulative, not per request; backend identity and reset timestamp travel with each sample.
      // In-flight/last idle flush may lag; no interpolation or fabricated zero for missing backend.
      const {rows:backends}=await client.query(`
        SELECT a.*, to_jsonb(w) AS wal,
         (SELECT jsonb_agg(to_jsonb(i) ORDER BY i.object,i.context) FROM pg_stat_get_backend_io(a.pid) i) AS io
        FROM (${clients}) a LEFT JOIN LATERAL pg_stat_get_backend_wal(a.pid) w ON true`);
      const {rows:[cluster]}=await client.query(`SELECT
        (SELECT to_jsonb(w) FROM pg_stat_wal w) AS wal,
        (SELECT to_jsonb(c) FROM pg_stat_checkpointer c) AS checkpointer,
        (SELECT jsonb_agg(to_jsonb(i)) FROM pg_stat_io i WHERE i.backend_type IN ('checkpointer','background writer','autovacuum worker')) AS background_io`);
      backendIo.push({startedEpochMs:ioStart,endedEpochMs:epoch(),backends,cluster,hostPressure:hostSnapshot()});
    }
    await delay(10);
  }
} finally {
  await client.end();
  writeFileSync(output,JSON.stringify({intervalTargetMs:10,ioIntervalTargetMs:1000,sampleCount:samples.length,observedWriters,observedReaders,
    note:'Cumulative backend statistics can lag >=1s; backend loss/reset is inconclusive. No per-round causal attribution from deltas.',
    observerCpuUsage:process.cpuUsage(cpuStarted),observerRss:process.memoryUsage().rss, samples,backendIo}));
}
if(!samples.length||!observedWriters||!observedReaders) throw new Error('Missing labelled synthetic writer/reader observations');
