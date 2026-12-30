import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { jobRuns, recordJob, resetJobRuns } from '../../src/server/jobs';
import { logger } from '../../src/server/logger';
import { queueHealth, queueProblem, queueStatus } from '../../src/server/queueHealth';

const status = () => jobRuns().find(row => row.name === queueStatus)!;
const problem = Object.assign(new Error('password=very-private postgresql://user:secret@host/service'), { code:'08006' });

describe('PostgreSQL periodic job health', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(logger,'warn').mockImplementation(()=>{});
    vi.spyOn(logger,'info').mockImplementation(()=>{});
    resetJobRuns();
  });
  afterEach(() => { vi.restoreAllMocks(); vi.useRealTimers(); resetJobRuns(); });

  it('does not declare recovery on startup, an unrelated enqueue or an unrelated worker success', () => {
    const queue = queueHealth();
    expect(status().ok).toBeUndefined();
    queue.failure(problem, 'newsroom', 'producer', 'publishNews');
    const since = status().incident?.since;
    expect(status()).toMatchObject({ok:false, error:expect.stringContaining('الاتصال')});
    vi.advanceTimersByTime(10_000);
    queue.success('services','producer','notification-delivery');
    queue.success('newsroom','worker','publishNews');
    queue.success('newsroom','producer','bulletinMedia');
    expect(status().ok).toBe(false);
    queue.success('newsroom','producer','publishNews');
    expect(status()).toMatchObject({ok:true,incident:{since,resolvedAt:new Date().toISOString()}});
    expect(status().error).toBeUndefined();
    expect(logger.info).toHaveBeenCalledTimes(1);
    queue.success('newsroom','producer','publishNews');
    expect(logger.info).toHaveBeenCalledTimes(1);
  });

  it('keeps every failing lane and stage despite throttling and records a new incident within a minute',()=>{
    const queue=queueHealth();
    queue.failure(problem,'newsroom','worker');
    queue.failure(problem,'newsroom','worker');
    queue.failure(problem,'newsroom','producer','personalReminders');
    queue.failure(problem,'services','producer','notification-delivery');
    expect(logger.warn).toHaveBeenCalledTimes(3);
    queue.success('newsroom','producer','personalReminders');
    queue.success('services','worker','notification-delivery');
    queue.success('services','producer','notification-delivery');
    expect(status().ok).toBe(false);
    queue.success('newsroom','worker','publishNews');
    expect(status().ok).toBe(true);
    vi.advanceTimersByTime(1000);
    queue.failure(problem,'newsroom','worker');
    expect(status().incident).toEqual({since:new Date().toISOString()});
    expect(logger.warn).toHaveBeenCalledTimes(4);
  });

  it('does not mark a periodic operation successful just because the producer returned',()=>{
    const queue=queueHealth();
    queue.failure(problem,'services','producer','notification-delivery');
    recordJob('الإشعارات',problem);
    queue.success('services','producer','notification-delivery');
    expect(status().ok).toBe(true);
    expect(jobRuns().find(r=>r.name==='الإشعارات')?.ok).toBe(false);
    recordJob('الإشعارات');
    expect(jobRuns().find(r=>r.name==='الإشعارات')?.ok).toBe(true);
  });

  it('classifies nested driver failures and logs allowlisted data only',()=>{
    expect(queueProblem(new Error('pool error',{cause:problem})).code).toBe('08006');
    expect(queueProblem(new Error('timeout exceeded when trying to connect')).code).toBe('TIMEOUT');
    expect(queueProblem({code:'secret'}).code).toBe('UNKNOWN');
    const queue=queueHealth();
    queue.failure(problem,'services','producer','notification-delivery');
    queue.failure({code:'secret',message:'unsafe'},'newsroom','worker');
    expect(JSON.stringify([vi.mocked(logger.warn).mock.calls,jobRuns()])).not.toMatch(/password|private|secret|postgresql:\/\/|unsafe/);
    expect(logger.warn).toHaveBeenCalledWith(expect.any(String),expect.objectContaining({lane:'services',stage:'producer',code:'08006'}));
  });
});
