import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compareReadBoundaries } from './indexedTaskLauncherReadIoEvidence.mjs';

const schema = 'madar_test_a0123456789b';
const name = 'madar-nrcs-indexed:' + schema;
const context = { object: 'relation', context: 'normal', stats_reset: '2026-01-01T00:00:00.000Z',
  reads: 8, read_bytes: 65536, read_time: 4, writes: 0, write_bytes: 0, write_time: 0, fsyncs: 0, fsync_time: 0, hits: 12 };
const wal = { stats_reset: '2026-01-01T00:00:00.000Z', wal_records: 2, wal_fpi: 1, wal_bytes: 8000, wal_fpi_bytes: 7900, wal_buffers_full: 0 };
const row = (patch = {}) => ({ pid: 100, backend_start: '2026-01-01T00:00:00.000Z',
  application_name: name, state: 'idle', wal, io: [context], ...patch });

test('reports positive read WAL and relation I/O only for matched idle backend identity', () => {
  const after = row({wal:{...wal,wal_records:5,wal_fpi:3,wal_bytes:12000,wal_fpi_bytes:11500}, io:[{...context, reads:9,read_bytes:73728,read_time:4.25,hits:16}]});
  const result = compareReadBoundaries({pids:[100],rows:[row()]}, {pids:[100],rows:[after]}, name);
  assert.equal(result.complete, true);
  assert.deepEqual(result.backends[0].wal, {wal_records:3,wal_fpi:2,wal_bytes:4000,wal_fpi_bytes:3600,wal_buffers_full:0});
  assert.equal(result.backends[0].io[0].reads,1);
  assert.equal(result.backends[0].io[0].read_bytes,8192);
  assert.equal(result.backends[0].io[0].read_time,0.25);
  assert.equal(result.backends[0].io[0].hits,4);
});
test('fails closed for PID turnover, stats reset, missing counters, active or unexpected reader', () => {
  const before={pids:[100],rows:[row()]};
  const rejected=[
    {pids:[101],rows:[row({pid:101})]}, {pids:[100],rows:[row({backend_start:'later'})]},
    {pids:[100],rows:[row({wal:{...wal,stats_reset:'later'}})]},
    {pids:[100],rows:[row({wal:Object.fromEntries(Object.entries(wal).filter(([key])=>key!=='stats_reset'))})]},
    {pids:[100],rows:[row({wal:{...wal,wal_bytes:100}})]},
    {pids:[100],rows:[row({wal:{...wal,wal_bytes:null}})]},
    {pids:[100],rows:[row({io:[]})]}, {pids:[100],rows:[row({state:'active'})]},
    {pids:[100],rows:[row({application_name:'madar-nrcs-read'})]},
  ];
  for(const after of rejected) assert.equal(compareReadBoundaries(before,after,name).complete,false);
});

test('matching missing reset identities cannot prove a delta', () => {
  const {stats_reset,...missing}=wal;
  const snapshot={pids:[100],rows:[row({wal:missing})]};
  assert.equal(compareReadBoundaries(snapshot,snapshot,name).complete,false);
});
