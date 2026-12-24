// External, diagnostic-only observer. Nothing runs in the web process or is
// written to disk until the measured arm ends, except the startup-ready marker.
import pg from 'pg';
import { writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';

const connectionString = process.env.POSTGRES_TEST_URL;
const output = process.argv[2];
const target = connectionString && new URL(connectionString);
if (process.env.GITHUB_ACTIONS !== 'true' || process.env.MADAR_SEARCH_BUSINESS_TRACE !== '1' ||
    !output || target?.hostname !== '127.0.0.1' || target.pathname !== '/madar_search') {
  throw new Error('Expected the disposable GitHub diagnostic PostgreSQL service');
}
const appPattern = '^madar-nrcs-business:madar_test_[a-f0-9]{12}$';
const client = new pg.Client({ connectionString, application_name: 'madar-diagnostic-observer',
  connectionTimeoutMillis: 5000, statement_timeout: 2000 });
let stopped = false;
process.on('SIGTERM', () => { stopped = true; });
process.on('SIGINT', () => { stopped = true; });
const epoch = () => performance.timeOrigin + performance.now();
const samples = [], backendIo = [];
let nextIo = 0;
let observedRows = 0;
await client.connect();
try {
  const checks = await client.query("SELECT current_database() AS database, current_setting('track_io_timing') AS io, current_setting('track_wal_io_timing') AS wal, current_setting('fsync') AS fsync, current_setting('full_page_writes') AS full_page_writes, current_setting('synchronous_commit') AS synchronous_commit");
  const settings = checks.rows[0];
  if (settings.database !== 'madar_search' || Object.entries(settings).some(([key,value]) => key !== 'database' && value !== 'on'))
    throw new Error('Disposable service timing/durability settings differ from plan');
  writeFileSync(output + '.ready', 'ready');
  while (!stopped) {
    const startedEpochMs = epoch();
    const { rows } = await client.query(
      `SELECT pid, application_name, state, wait_event_type, wait_event,
         (extract(epoch from clock_timestamp()) * 1000)::double precision AS observed_epoch_ms
       FROM pg_stat_activity WHERE application_name ~ $1`, [appPattern]);
    const endedEpochMs = epoch();
    observedRows += rows.length;
    samples.push({ startedEpochMs, endedEpochMs, observations: rows });
    if (endedEpochMs >= nextIo) {
      nextIo = endedEpochMs + 1000;
      // Cumulative backend WAL counters can lag/vanish on disconnect; these are observations, not per-transaction claims.
      const ioStart = epoch();
      const { rows: io } = await client.query(
        `SELECT a.pid, a.application_name, io.context, io.writes, io.write_bytes, io.write_time,
           io.fsyncs, io.fsync_time, io.stats_reset
         FROM pg_stat_activity a CROSS JOIN LATERAL pg_stat_get_backend_io(a.pid) io
         WHERE a.application_name ~ $1 AND io.object = 'wal'`, [appPattern]);
      const { rows: wal } = await client.query(
        `SELECT a.pid, a.application_name, w.wal_records, w.wal_fpi, w.wal_bytes, w.wal_buffers_full, w.stats_reset
         FROM pg_stat_activity a CROSS JOIN LATERAL pg_stat_get_backend_wal(a.pid) w
         WHERE a.application_name ~ $1`, [appPattern]);
      backendIo.push({ startedEpochMs: ioStart, endedEpochMs: epoch(), io, wal });
    }
    await delay(10);
  }
} finally {
  await client.end();
  writeFileSync(output, JSON.stringify({ intervalTargetMs: 10, ioIntervalTargetMs: 1000,
    sampleCount: samples.length, observedRows, samples, backendIo }));
}
if (!samples.length || !observedRows) throw new Error('No synthetic writer wait samples observed');
