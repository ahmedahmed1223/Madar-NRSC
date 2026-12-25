import { expect, it, vi } from 'vitest';
import { businessTraceEnabled, indexedReadDiagnosticName, beginDbTrace, recordDbTrace, endDbTrace, summarizeBusinessTrace } from '../../src/server/postgres/businessTrace';

it('requires explicit opt-in and an isolated test schema on loopback', () => {
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('GITHUB_ACTIONS','true');
  vi.stubEnv('MADAR_SEARCH_BUSINESS_TRACE', '1');
  try {
    expect(businessTraceEnabled('madar_test_abcdef012345', 'postgresql://x@127.0.0.1/madar_search')).toBe(true);
    expect(businessTraceEnabled('public', 'postgresql://x@127.0.0.1/madar_search')).toBe(false);
    expect(businessTraceEnabled('madar_test_abcdef012345', 'postgresql://x@external.test/madar_search')).toBe(false);
    vi.stubEnv('NODE_ENV', 'production');
    expect(businessTraceEnabled('madar_test_abcdef012345', 'postgresql://x@127.0.0.1/madar_search')).toBe(false);
    vi.stubEnv('NODE_ENV', 'test');
    vi.stubEnv('MADAR_SEARCH_BUSINESS_TRACE', '0');
    expect(businessTraceEnabled('madar_test_abcdef012345', 'postgresql://x@127.0.0.1/madar_search')).toBe(false);
  } finally {
    vi.unstubAllEnvs();
  }
});

it('reports monotonic phase durations and SQL fingerprints without SQL text or values', () => {
  beginDbTrace();
  recordDbTrace('SELECT private_fixture_field FROM fake_table WHERE value=$1', 4, 2);
  recordDbTrace('COMMIT', 3, 2);
  const spans = endDbTrace();
  const trace = summarizeBusinessTrace(10, 12, 25, { receivedAt: 13, completedAt: 23, spans });
  expect(trace).toMatchObject({ queueMs: 2, dispatchMs: 1, executeMs: 10, replyMs: 2, rpcMs: 7, pgMs: 4, commitRpcMs: 3, commitPgMs: 2 });
  expect(spans.map(span => span.operation)).toEqual(['SELECT', 'COMMIT']);
  expect(JSON.stringify(trace)).not.toContain('private_fixture_field');
  expect(JSON.stringify(trace)).not.toContain('fake_table');
  expect(endDbTrace()).toEqual([]);
});

it('retains an exact synthetic backend and epoch interval for correlation with independent wait samples', () => {
  beginDbTrace();
  recordDbTrace('COMMIT', 12, 10, { backendPid: 1234, startedEpochMs: 1000.5, endedEpochMs: 1010.5 });
  const trace = endDbTrace();
  expect(trace[0]).toMatchObject({ operation: 'COMMIT', rpcMs: 12, pgMs: 10,
    window: { backendPid: 1234, startedEpochMs: 1000.5, endedEpochMs: 1010.5 } });
});

it('labels only synthetic indexed readers on the disposable CI service', () => {
  for (const [key, value] of Object.entries({NODE_ENV:'test', GITHUB_ACTIONS:'true', MADAR_SEARCH_BUSINESS_TRACE:'1', MADAR_SEARCH_READ_IO_TRACE:'1'})) vi.stubEnv(key,value);
  try {
    const schema='madar_test_abcdef012345';
    const target='postgresql://x@127.0.0.1/madar_search';
    expect(indexedReadDiagnosticName(schema,target,true)).toBe('madar-nrcs-indexed:'+schema);
    expect(indexedReadDiagnosticName(schema,target,false)).toBeUndefined();
    expect(indexedReadDiagnosticName(schema,target.replace('madar_search','other'),true)).toBeUndefined();
    expect(indexedReadDiagnosticName(schema,target.replace('127.0.0.1','host.example'),true)).toBeUndefined();
    expect(indexedReadDiagnosticName('public',target,true)).toBeUndefined();
    vi.stubEnv('NODE_ENV','production');
    expect(indexedReadDiagnosticName(schema,target,true)).toBeUndefined();
  } finally { vi.unstubAllEnvs(); }
});
