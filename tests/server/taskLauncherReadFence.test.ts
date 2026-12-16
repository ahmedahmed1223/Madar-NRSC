import assert from 'node:assert/strict';
import { it, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { createSearchIngress, createSearchPrechecks, createTaskSearchSaveGate, queueIndexedTaskLauncherReads } from '../../src/server/indexedTaskLauncherReader';
import { classifyTaskLauncherSearch, releaseTaskLauncherSearch, type LauncherSnapshot, type LauncherStamp } from '../../src/server/taskLauncherReadFence';

const binding = { schema: 'synthetic', databaseId: 'db1', generation: 4, userId: 'user1', sessionId: 'session1', stationId: 'gaza' };
const stamp: LauncherStamp = { ...binding, revision: '9007199254740993', expiresAtMs: 2000,
  active: true, credentialPresent: true, mustChangePassword: false };
const empty: LauncherSnapshot = { kind: 'complete', stamp, hits: [] };
const unavailable = { kind: 'unavailable' };

it('bounds pending proofs and never reuses a slot after an uncertified drain', async () => {
  let release!: () => void;
  const stall = new Promise<void>(resolve => { release = resolve; });
  let started = 0;
  const read = queueIndexedTaskLauncherReads(async () => { started++; await stall; throw new Error('uncertified'); });
  const input = { ...binding, query: 'q', dbId: binding.databaseId, signal: new AbortController().signal, deadlineAt: performance.now() + 1000 };
  const jobs = Array.from({ length: 50 }, () => read(input));
  assert.equal(await read(input), undefined);
  release();
  const results = await Promise.allSettled(jobs);
  assert.equal(started, 3);
  assert.equal(results.filter(r => r.status === 'rejected').length, 3);
  assert.equal(await read(input), undefined);
});

it('keeps the oldest waiting proof moving when one reader stalls', async () => {
  const started: string[] = [];
  let release!: () => void;
  const stall = new Promise<void>(resolve => { release = resolve; });
  const read = queueIndexedTaskLauncherReads(async input => {
    started.push(input.query);
    if (input.query === '1') await stall;
    return [];
  });
  const input = { ...binding, dbId: binding.databaseId, signal: new AbortController().signal, deadlineAt: performance.now() + 1000 };
  const jobs = ['1','2','3','4','5'].map(query => read({ ...input, query }));
  try {
    await jobs[4];
    assert.deepEqual(started, ['1','2','3','4','5']);
  } finally { release(); await Promise.all(jobs); }
});

it('releases a genuinely complete authorized empty search', () => {
  assert.deepEqual(releaseTaskLauncherSearch(binding, empty, empty, stamp, 1000, true), { kind: 'complete', hits: [] });
});

it('withholds stale identities, changed exact revisions and invalid current credentials', () => {
  const changes: Array<Partial<LauncherStamp>> = [
    { schema: 'other' }, { databaseId: 'db2' }, { generation: 5 }, { userId: 'user2' }, { sessionId: 'session2' },
    { revision: '9007199254740992' }, { revision: '09007199254740993' }, { revision: '9007199254740993\n' },
    { expiresAtMs: Number.NaN }, { expiresAtMs: 1000 }, { expiresAtMs: 2001 },
    { active: false }, { credentialPresent: false }, { mustChangePassword: true },
  ];
  for (const change of changes) {
    assert.deepEqual(releaseTaskLauncherSearch(binding, empty, empty, { ...stamp, ...change }, 1000, true), unavailable);
  }
  assert.deepEqual(releaseTaskLauncherSearch(binding, empty, empty, stamp, Number.NaN, true), unavailable);
});

it('withholds missing, incomplete or disconnected evidence even if other snapshots are empty', () => {
  assert.deepEqual(releaseTaskLauncherSearch(binding, undefined, empty, stamp, 1000, true), unavailable);
  assert.deepEqual(releaseTaskLauncherSearch(binding, empty, empty, undefined, 1000, true), unavailable);
  assert.deepEqual(releaseTaskLauncherSearch(binding, empty, { kind: 'unsupported' }, stamp, 1000, true), unavailable);
  assert.deepEqual(releaseTaskLauncherSearch(binding, { kind: 'unavailable' }, empty, stamp, 1000, true), unavailable);
  assert.deepEqual(releaseTaskLauncherSearch(binding, empty, empty, stamp, 1000, false), unavailable);
  const previous = { ...empty, stamp: { ...stamp, revision: '9007199254740992' } };
  assert.deepEqual(releaseTaskLauncherSearch(binding, previous, empty, stamp, 1000, true), unavailable);
});

it('rejects invalid identity bindings even when every source agrees', () => {
  for (const broken of [{ generation: -1 }, { generation: Infinity }, { generation: 4.25 }, { databaseId: '' }, { sessionId: ' ' }]) {
    const invalidBinding = { ...binding, ...broken };
    const invalidStamp = { ...stamp, ...broken };
    const snapshot = { ...empty, stamp: invalidStamp };
    assert.deepEqual(releaseTaskLauncherSearch(invalidBinding, snapshot, snapshot, invalidStamp, 1000, true), unavailable);
  }
});

it('releases only safe projection when both complete snapshots agree on every visible field', () => {
  const visible = { id: 'task', title: 'تحرير الخبر', assignee: 'محرر', status: 'TODO' } as const;
  const hit = { ...visible, rawPayload: 'private' };
  const first = { ...empty, hits: [hit] };
  const second = { ...empty, hits: [{ ...hit, rawPayload: 'other private value' }] };
  assert.deepEqual(releaseTaskLauncherSearch(binding, first, second, stamp, 1000, true), { kind: 'complete', hits: [visible] });
  for (const changed of [{ id: 'other' }, { title: 'عنوان آخر' }, { assignee: 'غيره' }, { status: 'COMPLETED' as const }]) {
    assert.deepEqual(releaseTaskLauncherSearch(binding, first, { ...empty, hits: [{ ...hit, ...changed }] }, stamp, 1000, true), unavailable);
  }
  for (const wrong of [Object.create(visible), { ...hit, id: '' }, { ...hit, title: ' ' }]) {
    const invalid = { ...empty, hits: [wrong] };
    assert.deepEqual(releaseTaskLauncherSearch(binding, invalid, invalid, stamp, 1000, true), unavailable);
  }
});


it('withholds a station-changed or stationless actor at the same exact revision', () => {
  const result = { ...empty, hits: [{ id: 'task', title: 'متابعة الخبر', assignee: 'مراسل', status: 'TODO' as const }] };
  const moved = { ...stamp, stationId: 'beirut' };
  const movedSnapshot = { ...result, stamp: moved };
  assert.deepEqual(releaseTaskLauncherSearch(binding, result, result, stamp, 1000, true),
    { kind: 'complete', hits: result.hits });
  assert.deepEqual(releaseTaskLauncherSearch(binding, movedSnapshot, result, stamp, 1000, true), unavailable);
  assert.deepEqual(releaseTaskLauncherSearch(binding, result, movedSnapshot, stamp, 1000, true), unavailable);
  assert.deepEqual(releaseTaskLauncherSearch(binding, result, result, moved, 1000, true), unavailable);
  const missing = { ...stamp, stationId: '' };
  const missingSnapshot = { ...result, stamp: missing };
  assert.deepEqual(releaseTaskLauncherSearch({ ...binding, stationId: '' }, missingSnapshot, missingSnapshot, missing, 1000, true), unavailable);
});


it('restarts a discarded proof when a commit advances between reads without releasing older hits', () => {
  const next = { ...stamp, revision: '9007199254740994' };
  const previous: LauncherSnapshot = { ...empty, hits: [{ id: 'task', title: 'نسخة قديمة', status: 'TODO', assignee: '' }] };
  const changed = { ...empty, stamp: next };
  assert.deepEqual(classifyTaskLauncherSearch(binding, previous, changed, next, 1000, true),
    { kind: 'retry-revision', revision: next.revision });
  assert.deepEqual(classifyTaskLauncherSearch(binding, changed, previous, next, 1000, true), unavailable);
  assert.deepEqual(classifyTaskLauncherSearch(binding, previous, previous, stamp, 1000, true, next.revision), unavailable);
  assert.deepEqual(classifyTaskLauncherSearch(binding, changed, changed, next, 1000, true, next.revision),
    { kind: 'complete', hits: [] });
});


it.each([0, 2])('prioritizes a save arriving immediately after queued reader %i', async after => {
  const gate = createTaskSearchSaveGate();
  const ingress = createSearchIngress(gate, 1000);
  const order: number[] = [];
  await new Promise<void>(resolve => {
    for (let index = 0; index < 6; index++) {
      ingress.schedule({method:'POST',url:'/api/v1/data/task-launcher-search',aborted:false}, {destroyed:false}, () => {
        order.push(index);
        if (index === after) {
          const finish = gate.startWrite();
          setImmediate(() => {
            order.push(99);
            finish();
          });
        }
        if (index === 5) resolve();
      });
    }
  });
  const expected = [0,1,2,3,4,5];
  expected.splice(after + 1, 0, 99);
  assert.deepEqual(order, expected);
});

it('defers raw search requests while allowing a sync to enter first with bounded backlog', async () => {
  const gate = createTaskSearchSaveGate();
  const ingress = createSearchIngress(gate, 500);
  const seen: string[] = [];
  const request = () => ({ method: 'POST', url: '/api/v1/data/task-launcher-search', aborted: false });
  const readers = Array.from({length: 51}, request);
  const response = {destroyed: false};
  const entered = new Promise<void>(resolve => {
    for (const reader of readers) {
      ingress.schedule(reader, response, () => {
        const state = ingress.take(reader)!;
        seen.push(state.busy ? 'busy' : 'read');
        if (seen.length === 51) resolve();
      });
    }
  });
  const finish = gate.startWrite();
  readers[0].aborted = true;
  ingress.schedule({...request(),url:'/api/v1/data/sync'}, response, () => seen.push('save'));
  await gate.yieldAdmission();
  assert.deepEqual(seen,['busy','save']);
  finish();
  await entered;
  assert.equal(seen.filter(value => value === 'read').length,49);
  assert.equal(ingress.take(readers[1]), undefined);
});

it('a stalled writer cannot exhaust the entire burst budget or steal the next save window', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const gate = createTaskSearchSaveGate();
    const ingress = createSearchIngress(gate, 1200);
    const release = gate.startWrite();
    const deadline = performance.now() + 1200;
    const ready = gate.waitUntilIdle(deadline);
    const blocked = gate.waitUntilIdle(performance.now() + 50);
    let admitted = 0;
    for (let index = 0; index < 50; index++) {
      const req = {method:'POST', url:'/api/v1/data/task-launcher-search', aborted:false};
      ingress.schedule(req, {destroyed:false}, () => {
        assert.deepEqual(ingress.take(req), {deadline, busy: false});
        admitted++;
      });
    }
    await vi.advanceTimersByTimeAsync(90);
    assert.equal(await blocked, false);
    const overlapping = gate.startWrite();
    assert.equal(admitted, 0);
    await vi.advanceTimersByTimeAsync(10);
    assert.equal(gate.writerHasPriority, false);
    assert.equal(await ready, true);
    for (let i = 0; i < 52; i++) await new Promise<void>(done => setImmediate(done));
    assert.equal(admitted, 50);
    release();
    overlapping();
    const next = gate.startWrite();
    release();
    assert.equal(gate.writerHasPriority, true);
    next();
    assert.equal(gate.writerHasPriority, false);
    assert.equal(vi.getTimerCount(), 0);
  } finally {
    vi.useRealTimers();
  }
});

it('gives a pending save priority without giving an expired search permission to proceed', async () => {
  const gate = createTaskSearchSaveGate();
  const done = gate.startWrite();
  const anotherDone = gate.startWrite();
  assert.equal(await gate.waitUntilIdle(performance.now() - 1), false);
  const cancelled = new AbortController();
  const abortedRead = gate.waitUntilIdle(performance.now() + 1_000, cancelled.signal);
  cancelled.abort();
  assert.equal(await abortedRead, false);
  const ready = gate.waitUntilIdle(performance.now() + 1_000);
  done();
  done();
  assert.equal(await gate.waitUntilIdle(performance.now() + 10), false);
  anotherDone();
  assert.equal(await ready, true);
});

it('shares the admission window and lets a save in the same burst acquire priority', async () => {
  const gate = createTaskSearchSaveGate();
  const burst = gate.yieldAdmission();
  assert.equal(gate.yieldAdmission(), burst);
  const finish = gate.startWrite();
  await burst;
  const aborted = new AbortController();
  const scheduledRead = gate.waitUntilIdle(performance.now() + 1000, aborted.signal);
  aborted.abort();
  assert.equal(await scheduledRead, false);
  finish();
  const next = gate.yieldAdmission();
  assert.notEqual(next, burst);
  await next;
  assert.equal(await gate.waitUntilIdle(performance.now() + 1000), true);
});

it('ends provisional write priority when synchronous admission rejects without a response event', async () => {
  const gate = createTaskSearchSaveGate();
  const deadlineAt = performance.now() + 1_000;
  assert.throws(() => gate.duringWriteAdmission(() => { throw new Error('rejected request'); }), /rejected request/);
  assert.equal(await gate.waitUntilIdle(deadlineAt), true);
});

it('retains the actual save lease after provisional priority ends', async () => {
  const gate = createTaskSearchSaveGate();
  let finishSave!: () => void;
  gate.duringWriteAdmission(() => { finishSave = gate.startWrite(); });
  const cancelled = new AbortController();
  const deadlineAt = performance.now() + 1_000;
  const waiting = gate.waitUntilIdle(deadlineAt, cancelled.signal);
  cancelled.abort();
  assert.equal(await waiting, false);
  finishSave();
  assert.equal(await gate.waitUntilIdle(deadlineAt), true);
});

it('queues prechecks fairly, dropping cancelled and expired requests without leaking slots', async () => {
  const checks = createSearchPrechecks();
  const response = () => Object.assign(new EventEmitter(), { destroyed: false });
  const deadline = performance.now()+2000;
  const active = await Promise.all(Array.from({length: 3}, () => checks.acquire(deadline,response())));
  const closed = response();
  const cancelled = checks.acquire(deadline,closed);
  closed.emit('close');
  assert.equal(await cancelled, undefined);
  assert.equal(closed.listenerCount('close'), 0);
  assert.equal(await checks.acquire(performance.now()+5,response()), undefined);
  const order: number[] = [];
  const queue = [1,2].map(n => checks.acquire(deadline,response()).then(done => {order.push(n); return done;}));
  active[0]!();
  active[0]!();
  const first = await queue[0];
  assert.deepEqual(order,[1]);
  first!();
  const second = await queue[1];
  assert.deepEqual(order,[1,2]);
  second!();
  active[1]!();
  active[2]!();
});

it('coalesces a burst only for scheduling and starts a fresh window for later arrivals', async () => {
  const gate = createTaskSearchSaveGate();
  const finish = gate.startWrite();
  const first = gate.yieldBurst(performance.now() + 1000);
  assert.equal(gate.yieldBurst(performance.now() + 1000), first);
  await gate.yieldAdmission();
  const next = gate.yieldBurst(performance.now() + 1000);
  assert.notEqual(next, first);
  finish();
  assert.deepEqual(await Promise.all([first,next]), [true,true]);
});
