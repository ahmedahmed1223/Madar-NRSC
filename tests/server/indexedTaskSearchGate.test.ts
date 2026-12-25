import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CSRF_HEADER, SESSION_COOKIE } from '../../src/server/auth';
import { bindTaskSearchWriteResponse, createSearchIngress, createTaskSearchSaveGate } from '../../src/server/indexedTaskLauncherReader';

const VALID_TOKEN = 'A'.repeat(43);

function mockReq(method: string, url: string, cookie?: string) {
  return {
    method,
    url,
    aborted: false,
    headers: cookie ? { cookie, [CSRF_HEADER]: 'web' } : {},
  };
}

function mockRes() {
  const emitter = new EventEmitter();
  return Object.assign(emitter, { destroyed: false });
}

describe('createSearchIngress and createTaskSearchSaveGate', () => {
  afterEach(() => {
    vi.useRealTimers();
  });


  it('preserves the response flush grace on normal finish then close, as emitted by Node HTTP', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();
    const res = Object.assign(new EventEmitter(), { writableFinished: false });
    const release = vi.fn(gate.startWrite());
    bindTaskSearchWriteResponse(res, release);
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
    expect(gate.writerHasPriority).toBe(true);
    expect(release).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.writerHasPriority).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.writerHasPriority).toBe(false);
    expect(release).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(100);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('releases once on premature response close without waiting for the grace', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();
    const res = Object.assign(new EventEmitter(), { writableFinished: false });
    const release = vi.fn(gate.startWrite());
    bindTaskSearchWriteResponse(res, release);
    res.emit('close');
    expect(gate.writerHasPriority).toBe(false);
    res.emit('finish');
    await vi.advanceTimersByTimeAsync(100);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('bounds the response lease when neither finish nor close is emitted', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();
    const res = Object.assign(new EventEmitter(), { writableFinished: false });
    const release = vi.fn(gate.startWrite());
    bindTaskSearchWriteResponse(res, release);
    await vi.advanceTimersByTimeAsync(6);
    expect(gate.writerHasPriority).toBe(false);
    res.emit('finish');
    res.emit('close');
    await vi.advanceTimersByTimeAsync(100);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it('skips isEnabled for non-search requests and checks once per burst for search requests', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();
    const isEnabled = vi.fn(() => true);
    const ingress = (createSearchIngress as unknown as (
      g: ReturnType<typeof createTaskSearchSaveGate>,
      b: number,
      enabled?: () => boolean,
    ) => ReturnType<typeof createSearchIngress>)(gate, 500, isEnabled);

    let nonSearchDispatched = 0;
    ingress.schedule(mockReq('GET', '/api/health'), mockRes(), () => { nonSearchDispatched++; });
    ingress.schedule(mockReq('POST', '/api/v1/data/sync'), mockRes(), () => { nonSearchDispatched++; });
    expect(nonSearchDispatched).toBe(2);
    expect(isEnabled).toHaveBeenCalledTimes(0);

    const dispatched: number[] = [];
    for (let i = 0; i < 50; i++) {
      ingress.schedule(
        mockReq('POST', '/api/v1/data/task-launcher-search'),
        mockRes(),
        () => dispatched.push(i),
      );
    }
    expect(isEnabled).toHaveBeenCalledTimes(1);
    expect(dispatched).toHaveLength(0);

    await vi.advanceTimersByTimeAsync(24);
    expect(isEnabled).toHaveBeenCalledTimes(2);
    await vi.runOnlyPendingTimersAsync();
    expect(dispatched.length).toBeGreaterThanOrEqual(1);
  });

  it('dispatches search requests immediately without queueing when isEnabled returns false', () => {
    const gate = createTaskSearchSaveGate();
    const isEnabled = vi.fn(() => false);
    const ingress = (createSearchIngress as unknown as (
      g: ReturnType<typeof createTaskSearchSaveGate>,
      b: number,
      enabled?: () => boolean,
    ) => ReturnType<typeof createSearchIngress>)(gate, 500, isEnabled);

    const req = mockReq('POST', '/api/v1/data/task-launcher-search');
    let dispatched = false;
    ingress.schedule(req, mockRes(), () => { dispatched = true; });
    expect(dispatched).toBe(true);
    expect(ingress.take(req)).toBeUndefined();
    expect(isEnabled).toHaveBeenCalledTimes(1);
  });

  it('dispatches queued burst immediately without gating if disabled before burst admission', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();
    let enabled = true;
    const isEnabled = vi.fn(() => enabled);
    const ingress = (createSearchIngress as unknown as (
      g: ReturnType<typeof createTaskSearchSaveGate>,
      b: number,
      enabled?: () => boolean,
    ) => ReturnType<typeof createSearchIngress>)(gate, 500, isEnabled);

    const reqs = Array.from({ length: 3 }, () => mockReq('POST', '/api/v1/data/task-launcher-search'));
    const dispatched: number[] = [];
    reqs.forEach((req, idx) => ingress.schedule(req, mockRes(), () => dispatched.push(idx)));
    expect(dispatched).toHaveLength(0);

    enabled = false;
    await vi.advanceTimersByTimeAsync(24);
    expect(dispatched).toEqual([0, 1, 2]);
    reqs.forEach(req => expect(ingress.take(req)).toBeUndefined());
  });

  it('acquires provisional priority on sync arrival with a valid session cookie and hands off without a gap', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();
    const ingress = createSearchIngress(gate, 500) as ReturnType<typeof createSearchIngress> & {
      handoffSync(req: ReturnType<typeof mockReq>): (() => void) | undefined;
    };

    // Without valid cookie: no priority.
    const anonReq = mockReq('POST', '/api/v1/data/sync');
    ingress.schedule(anonReq, mockRes(), () => {
      expect(gate.writerHasPriority).toBe(false);
    });
    const shortCookieReq = mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=short`);
    ingress.schedule(shortCookieReq, mockRes(), () => {
      expect(gate.writerHasPriority).toBe(false);
    });

    // With valid 43-char session cookie: immediate provisional priority.
    const syncReq = mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=${VALID_TOKEN}`);
    let priorityInsideDispatch = false;
    ingress.schedule(syncReq, mockRes(), () => {
      priorityInsideDispatch = gate.writerHasPriority;
    });
    expect(priorityInsideDispatch).toBe(true);
    expect(gate.writerHasPriority).toBe(true);

    // Handoff keeps priority continuously true during admission.
    const releaseIngress = ingress.handoffSync(syncReq);
    expect(typeof releaseIngress).toBe('function');
    expect(gate.writerHasPriority).toBe(true);
    let releaseOuter: (() => void) | undefined;
    gate.duringWriteAdmission(() => {
      releaseIngress?.();
      expect(gate.writerHasPriority).toBe(true);
      releaseOuter = gate.startWrite();
    });
    expect(gate.writerHasPriority).toBe(true);
    releaseOuter?.();
    expect(gate.writerHasPriority).toBe(false);

    // Finish event releases provisional lease when handoffSync never ran.
    const resFinish = mockRes();
    ingress.schedule(mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=${VALID_TOKEN}`), resFinish, () => {});
    expect(gate.writerHasPriority).toBe(true);
    resFinish.emit('finish');
    expect(gate.writerHasPriority).toBe(false);

    // Close event releases provisional lease.
    const resClose = mockRes();
    ingress.schedule(mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=${VALID_TOKEN}`), resClose, () => {});
    expect(gate.writerHasPriority).toBe(true);
    resClose.emit('close');
    expect(gate.writerHasPriority).toBe(false);

    // 25ms safety cap releases stalled provisional lease.
    ingress.schedule(mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=${VALID_TOKEN}`), mockRes(), () => {});
    expect(gate.writerHasPriority).toBe(true);
    await vi.advanceTimersByTimeAsync(24);
    expect(gate.writerHasPriority).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.writerHasPriority).toBe(false);
  });

  it('never grants priority for CSRF-invalid or disabled sync arrivals; one non-renewable provisional lease per reader wave', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const gate = createTaskSearchSaveGate();
    let enabled = true;
    const ingress = createSearchIngress(gate, 500, () => enabled);
    const candidate = () => mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=${VALID_TOKEN}`);
    const noHeader = candidate();
    delete noHeader.headers[CSRF_HEADER];
    ingress.schedule(noHeader, mockRes(), () => expect(gate.writerHasPriority).toBe(false));
    enabled = false;
    ingress.schedule(candidate(), mockRes(), () => expect(gate.writerHasPriority).toBe(false));
    enabled = true;
    const first = candidate();
    ingress.schedule(first, mockRes(), () => expect(gate.writerHasPriority).toBe(true));
    const order: string[] = [];
    ingress.schedule(mockReq('POST', '/api/v1/data/task-launcher-search'), mockRes(), () => order.push('read'));
    for (let i = 0; i < 10; i++) ingress.schedule(candidate(), mockRes(), () => {});
    await vi.advanceTimersByTimeAsync(25);
    expect(gate.writerHasPriority).toBe(false);
    for (let i = 0; i < 10; i++) ingress.schedule(candidate(), mockRes(), () => {});
    expect(gate.writerHasPriority).toBe(false);
    await new Promise<void>(resolve => setImmediate(resolve));
    await new Promise<void>(resolve => setImmediate(resolve));
    expect(order).toEqual(['read']);
    gate.duringWriteAdmission(() => expect(gate.writerHasPriority).toBe(true));
    expect(gate.writerHasPriority).toBe(false);
  });

  it('a disabled arrival releases the provisional hint, drains queued readers and cannot grant fresh priority', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const gate = createTaskSearchSaveGate();
    let enabled = true;
    const ingress = createSearchIngress(gate, 500, () => enabled);
    const candidate = () => mockReq('POST', '/api/v1/data/sync', `${SESSION_COOKIE}=${VALID_TOKEN}`);
    ingress.schedule(candidate(), mockRes(), () => expect(gate.writerHasPriority).toBe(true));
    const read = mockReq('POST', '/api/v1/data/task-launcher-search');
    const dispatched = vi.fn();
    ingress.schedule(read, mockRes(), dispatched);
    enabled = false;
    ingress.schedule(candidate(), mockRes(), () => expect(gate.writerHasPriority).toBe(false));
    expect(dispatched).toHaveBeenCalledTimes(1);
    expect(ingress.take(read)).toBeUndefined();
    await vi.advanceTimersByTimeAsync(100);
    expect(dispatched).toHaveBeenCalledTimes(1);
  });

  it('cancels the 24ms admission timer when a write starts and resolves right after write completion', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();

    let resolved = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(5);
    expect(resolved).toBe(false);

    const releaseWrite = gate.startWrite();
    await vi.advanceTimersByTimeAsync(35);
    expect(resolved).toBe(false);

    releaseWrite();
    await Promise.resolve();
    expect(resolved).toBe(true);

    // Calling yieldAdmissionWhenIdle while writerHasPriority is already true waits for endPriority without a 24ms timer.
    const releaseWrite2 = gate.startWrite();
    let resolved2 = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolved2 = true; });
    await vi.advanceTimersByTimeAsync(30);
    expect(resolved2).toBe(false);
    releaseWrite2();
    await Promise.resolve();
    expect(resolved2).toBe(true);

    // 100ms writer-priority cap still protects readers from a stalled write.
    gate.startWrite();
    let resolved3 = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolved3 = true; });
    await vi.advanceTimersByTimeAsync(99);
    expect(resolved3).toBe(false);
    expect(gate.writerHasPriority).toBe(true);
    await vi.advanceTimersByTimeAsync(1);
    expect(gate.writerHasPriority).toBe(false);
    expect(resolved3).toBe(true);
  });

  it('does not crash or double-dispatch when disabled while dispatchNext is scheduled', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const immediates: Array<() => void> = [];
    const immSpy = vi.spyOn(globalThis, 'setImmediate').mockImplementation(((fn: () => void) => {
      immediates.push(fn);
      return {} as ReturnType<typeof setImmediate>;
    }) as typeof setImmediate);
    try {
      const gate = createTaskSearchSaveGate();
      let enabled = true;
      const isEnabled = vi.fn(() => enabled);
      const ingress = createSearchIngress(gate, 500, isEnabled);

      const burst1Reqs = Array.from({ length: 3 }, () => mockReq('POST', '/api/v1/data/task-launcher-search'));
      const burst2Req = mockReq('POST', '/api/v1/data/task-launcher-search');
      const counts = new Map<object, number>();
      const track = (req: object) => () => { counts.set(req, (counts.get(req) ?? 0) + 1); };

      burst1Reqs.forEach(req => ingress.schedule(req, mockRes(), track(req)));
      // Trigger admitBurst() for burst 1 (queues dispatchNext into immediates).
      await vi.advanceTimersByTimeAsync(24);
      expect(immediates).toHaveLength(1);
      expect(burst1Reqs.every(req => (counts.get(req) ?? 0) === 0)).toBe(true);

      // Queue burst 2 while burst 1's dispatchNext is still pending, then flip stop flag before burst 2 admits.
      ingress.schedule(burst2Req, mockRes(), track(burst2Req));
      enabled = false;
      await vi.advanceTimersByTimeAsync(24);

      // Flush the stale dispatchNext that was queued before admitBurst() emptied waiting.
      while (immediates.length) immediates.shift()!();

      for (const req of [...burst1Reqs, burst2Req]) {
        expect(counts.get(req)).toBe(1);
        expect(ingress.take(req)).toBeUndefined();
      }
    } finally {
      immSpy.mockRestore();
    }
  });

  it('does not crash or double-dispatch when disabled while dispatchNext awaits waitUntilIdle', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
    const immediates: Array<() => void> = [];
    const immSpy = vi.spyOn(globalThis, 'setImmediate').mockImplementation(((fn: () => void) => {
      immediates.push(fn);
      return {} as ReturnType<typeof setImmediate>;
    }) as typeof setImmediate);
    try {
      const gate = createTaskSearchSaveGate();
      let enabled = true;
      const isEnabled = vi.fn(() => enabled);
      const ingress = createSearchIngress(gate, 500, isEnabled);

      const burst1Reqs = Array.from({ length: 2 }, () => mockReq('POST', '/api/v1/data/task-launcher-search'));
      const burst2Req = mockReq('POST', '/api/v1/data/task-launcher-search');
      const counts = new Map<object, number>();
      const track = (req: object) => () => { counts.set(req, (counts.get(req) ?? 0) + 1); };

      burst1Reqs.forEach(req => ingress.schedule(req, mockRes(), track(req)));
      await vi.advanceTimersByTimeAsync(24);
      expect(immediates).toHaveLength(1);

      // Start a write before dispatchNext runs so dispatchNext suspends on gate.waitUntilIdle().
      const releaseWrite = gate.startWrite();
      immediates.shift()!();
      expect(counts.size).toBe(0);

      // Queue burst 2 during the active write, disable search, then release the write and finish the 24ms window.
      ingress.schedule(burst2Req, mockRes(), track(burst2Req));
      enabled = false;
      releaseWrite();
      await vi.advanceTimersByTimeAsync(24);

      // Flush any stale dispatchNext scheduled by waitUntilIdle continuation.
      while (immediates.length) immediates.shift()!();

      for (const req of [...burst1Reqs, burst2Req]) {
        expect(counts.get(req)).toBe(1);
        expect(ingress.take(req)).toBeUndefined();
      }
    } finally {
      immSpy.mockRestore();
    }
  });

  it('ignores stale dispatchNext after re-enabling search following a disabled drain', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const immediates: Array<() => void> = [];
    const immSpy = vi.spyOn(globalThis, 'setImmediate').mockImplementation(((fn: () => void) => {
      immediates.push(fn);
      return {} as ReturnType<typeof setImmediate>;
    }) as typeof setImmediate);
    try {
      const gate = createTaskSearchSaveGate();
      let enabled = true;
      const isEnabled = vi.fn(() => enabled);
      const ingress = createSearchIngress(gate, 500, isEnabled);

      const burst1Reqs = Array.from({ length: 2 }, () => mockReq('POST', '/api/v1/data/task-launcher-search'));
      const burst2Req = mockReq('POST', '/api/v1/data/task-launcher-search');
      const burst3Req = mockReq('POST', '/api/v1/data/task-launcher-search');
      const counts = new Map<object, number>();
      const track = (req: object) => () => { counts.set(req, (counts.get(req) ?? 0) + 1); };

      burst1Reqs.forEach(req => ingress.schedule(req, mockRes(), track(req)));
      await vi.advanceTimersByTimeAsync(24);
      expect(immediates).toHaveLength(1);
      ingress.schedule(burst2Req, mockRes(), track(burst2Req));
      enabled = false;
      await vi.advanceTimersByTimeAsync(24);

      // Re-enable before the stale immediate from burst 1 runs and enqueue burst 3.
      enabled = true;
      ingress.schedule(burst3Req, mockRes(), track(burst3Req));
      while (immediates.length) immediates.shift()!();
      expect(counts.get(burst3Req) ?? 0).toBe(0);

      await vi.advanceTimersByTimeAsync(24);
      while (immediates.length) immediates.shift()!();
      expect(counts.get(burst3Req)).toBe(1);
      expect(ingress.take(burst3Req)).toMatchObject({ busy: false });
    } finally {
      immSpy.mockRestore();
    }
  });

  it('flushes queued requests when a disabled request arrives during drain or at saturation', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const immediates: Array<() => void> = [];
    const immSpy = vi.spyOn(globalThis, 'setImmediate').mockImplementation(((fn: () => void) => {
      immediates.push(fn);
      return {} as ReturnType<typeof setImmediate>;
    }) as typeof setImmediate);
    try {
      const gate = createTaskSearchSaveGate();
      let enabled = true;
      const isEnabled = vi.fn(() => enabled);
      const ingress = createSearchIngress(gate, 500, isEnabled);

      // Case 1: !collecting && !isEnabled() while an earlier burst is draining.
      const burst1Reqs = Array.from({ length: 3 }, () => mockReq('POST', '/api/v1/data/task-launcher-search'));
      const disabledReq = mockReq('POST', '/api/v1/data/task-launcher-search');
      const counts = new Map<object, number>();
      const track = (req: object) => () => { counts.set(req, (counts.get(req) ?? 0) + 1); };

      burst1Reqs.forEach(req => ingress.schedule(req, mockRes(), track(req)));
      await vi.advanceTimersByTimeAsync(24);
      enabled = false;
      ingress.schedule(disabledReq, mockRes(), track(disabledReq));
      while (immediates.length) immediates.shift()!();

      for (const req of [...burst1Reqs, disabledReq]) {
        expect(counts.get(req)).toBe(1);
        expect(ingress.take(req)).toBeUndefined();
      }

      // Case 2: waiting.length >= 50 && !isEnabled() while draining.
      enabled = true;
      const fullReqs = Array.from({ length: 50 }, () => mockReq('POST', '/api/v1/data/task-launcher-search'));
      const overflowReq = mockReq('POST', '/api/v1/data/task-launcher-search');
      fullReqs.forEach(req => ingress.schedule(req, mockRes(), track(req)));
      await vi.advanceTimersByTimeAsync(24);
      enabled = false;
      ingress.schedule(overflowReq, mockRes(), track(overflowReq));
      while (immediates.length) immediates.shift()!();

      for (const req of [...fullReqs, overflowReq]) {
        expect(counts.get(req)).toBe(1);
        expect(ingress.take(req)).toBeUndefined();
      }
    } finally {
      immSpy.mockRestore();
    }
  });

  it('preserves the 24ms coalescing window after a prior write ends, and releases immediately after a post-window companion write finishes', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();

    // Scenario 1: Only a prior write finishes 1ms after the window opens -> keep the full 24ms deadline.
    const releasePriorOnly = gate.startWrite();
    await vi.advanceTimersByTimeAsync(1);
    let resolvedFirst = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolvedFirst = true; });
    await vi.advanceTimersByTimeAsync(1);
    releasePriorOnly();
    await Promise.resolve();
    expect(resolvedFirst).toBe(false);
    await vi.advanceTimersByTimeAsync(22);
    expect(resolvedFirst).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(resolvedFirst).toBe(true);

    // Scenario 2: Prior write finishes at +1ms (still held), then a companion write arrives and finishes -> release immediately.
    const releasePriorWrite = gate.startWrite();
    await vi.advanceTimersByTimeAsync(1);
    let resolvedSecond = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolvedSecond = true; });
    await vi.advanceTimersByTimeAsync(1);
    releasePriorWrite();
    await Promise.resolve();
    expect(resolvedSecond).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    const releaseCompanion = gate.startWrite();
    await vi.advanceTimersByTimeAsync(5);
    releaseCompanion();
    await Promise.resolve();
    expect(resolvedSecond).toBe(true);
  });
});
