import { EventEmitter } from 'node:events';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { SESSION_COOKIE } from '../../src/server/auth';
import { createSearchIngress, createTaskSearchSaveGate } from '../../src/server/indexedTaskLauncherReader';

const VALID_TOKEN = 'A'.repeat(43);

function mockReq(method: string, url: string, cookie?: string) {
  return {
    method,
    url,
    aborted: false,
    headers: cookie ? { cookie } : {},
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

    await vi.advanceTimersByTimeAsync(16);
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
    await vi.advanceTimersByTimeAsync(16);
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

  it('cancels the 16ms admission timer when a write starts and resolves right after write completion', async () => {
    vi.useFakeTimers();
    const gate = createTaskSearchSaveGate();

    let resolved = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolved = true; });
    await vi.advanceTimersByTimeAsync(5);
    expect(resolved).toBe(false);

    const releaseWrite = gate.startWrite();
    await vi.advanceTimersByTimeAsync(25);
    expect(resolved).toBe(false);

    releaseWrite();
    await Promise.resolve();
    expect(resolved).toBe(true);

    // Calling yieldAdmissionWhenIdle while writerHasPriority is already true waits for endPriority without a 16ms timer.
    const releaseWrite2 = gate.startWrite();
    let resolved2 = false;
    void gate.yieldAdmissionWhenIdle().then(() => { resolved2 = true; });
    await vi.advanceTimersByTimeAsync(20);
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
});
