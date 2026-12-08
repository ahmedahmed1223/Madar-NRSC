import { describe, expect, it } from 'vitest';
import { createAiBudget } from '../../src/server/aiBudget';
import { loadConfig } from '../../src/server/config';

describe('AI request budget', () => {
  it('uses the effective role allowance and persists usage between service instances', () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_DAILY_REQUESTS: '3', AI_DAILY_REQUESTS_BY_ROLE: '{"PRODUCER":1,"SEALED_DESK":0}' });
    const values = new Map<string, string>();
    const store = {
      getMeta: (name: string) => values.get(name),
      setMeta: (name: string, value: string) => { values.set(name, value); },
      transaction: <T>(work: () => T) => work(),
    };
    const at = Date.parse('2026-11-21T20:00:00Z');
    const first = createAiBudget(store, config.aiUsage);
    expect(first.take('reporter-1', 'PRODUCER', at)).toEqual({ allowed: true, budget: { limit: 1, remaining: 0, resetsAt: '2026-11-22T00:00:00.000Z' } });
    const reloaded = createAiBudget(store, config.aiUsage);
    expect(reloaded.take('reporter-1', 'PRODUCER', at).allowed).toBe(false);
    expect(reloaded.status('reporter-2', 'PRODUCER', at).remaining).toBe(1);
    expect(reloaded.take('elsewhere', 'SEALED_DESK', at).allowed).toBe(false);
    expect(reloaded.status('reporter-1', 'SUPER_ADMIN', at).remaining).toBe(2);
    expect(reloaded.status('reporter-1', 'PRODUCER', Date.parse('2026-11-22T00:00:00Z')).remaining).toBe(1);
  });

  it('does not reserve when quota storage reading fails', () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_DAILY_REQUESTS: '3' });
    let saved = 0;
    const budget = createAiBudget({
      getMeta: () => { throw Error('private storage diagnostic'); },
      setMeta: () => { saved++; },
      transaction: <T>(work: () => T) => work(),
    }, config.aiUsage);
    const result = budget.take('producer', 'PRODUCER', Date.parse('2026-11-21T20:00:00Z'));
    expect(result).toMatchObject({ allowed: false, budget: { remaining: 0, blocked: 'unverified-ledger' } });
    expect(JSON.stringify(result)).not.toContain('private storage diagnostic');
    expect(saved).toBe(0);
  });

  it('rejects a malformed override without exposing its input', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', AI_DAILY_REQUESTS_BY_ROLE: '{"PRODUCER":-1}' })).toThrow(/AI_DAILY_REQUESTS_BY_ROLE/);
  });
});
