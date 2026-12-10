import { randomUUID } from 'node:crypto';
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
    expect(first.take('reporter-1', 'PRODUCER', { now: at })).toEqual({ allowed: true, budget: { limit: 1, remaining: 0, resetsAt: '2026-11-22T00:00:00.000Z' } });
    const reloaded = createAiBudget(store, config.aiUsage);
    expect(reloaded.take('reporter-1', 'PRODUCER', { now: at }).allowed).toBe(false);
    expect(reloaded.status('reporter-2', 'PRODUCER', at).remaining).toBe(1);
    expect(reloaded.take('elsewhere', 'SEALED_DESK', { now: at }).allowed).toBe(false);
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
    const result = budget.take('producer', 'PRODUCER', { now: Date.parse('2026-11-21T20:00:00Z') });
    expect(result).toMatchObject({ allowed: false, budget: { remaining: 0, blocked: 'unverified-ledger' } });
    expect(JSON.stringify(result)).not.toContain('private storage diagnostic');
    expect(saved).toBe(0);
  });

  it('denies an uncertain reservation without repeating or refunding a recorded count', () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_DAILY_REQUESTS: '1' });
    let ledger: string | undefined;
    let transactions = 0;
    let writes = 0;
    const at = Date.parse('2026-11-21T20:00:00Z');
    const budget = createAiBudget({
      getMeta: () => ledger,
      setMeta: (_key, value) => { ledger = value; writes++; },
      transaction: <T>(work: () => T): T => {
        transactions++;
        work();
        throw Error('private acknowledgement diagnostic');
      },
    }, config.aiUsage);

    expect(budget.take('producer', 'PRODUCER', { now: at })).toEqual({
      allowed: false, budget: { limit: 1, remaining: 0, resetsAt: '2026-11-22T00:00:00.000Z', blocked: 'unverified-ledger' },
    });
    expect({ transactions, writes }).toEqual({ transactions: 1, writes: 1 });
    expect(ledger).toBe('{"day":"2026-11-21","counts":{"producer":1}}');
    expect(budget.status('producer', 'PRODUCER', at).remaining).toBe(0);
  });

  it('refuses replay after an uncertain acknowledgement across the UTC reset and key expiry', () => {
    const config = loadConfig({ NODE_ENV: 'test', AI_DAILY_REQUESTS: '1' });
    const values = new Map<string, string>();
    const storage = {
      getMeta: (name: string) => values.get(name),
      setMeta: (name: string, value: string) => { values.set(name, value); },
      transaction: <T>(work: () => T) => work(),
    };
    const at = Date.parse('2026-12-10T23:59:59Z');
    const requestKey = at + '.' + randomUUID();
    const uncertain = createAiBudget({ ...storage, transaction: <T>(work: () => T): T => {
      work();
      throw new Error('synthetic lost acknowledgement');
    } }, config.aiUsage);
    expect(uncertain.take('producer', 'PRODUCER', { now: at, requestKey })).toMatchObject({
      allowed: false, budget: { blocked: 'unverified-ledger' },
    });

    const reopened = createAiBudget(storage, config.aiUsage);
    expect(reopened.take('producer', 'PRODUCER', { now: at + 2000, requestKey })).toMatchObject({
      allowed: false, denial: 'request-repeated', budget: { remaining: 1 },
    });
    expect(reopened.take('producer', 'PRODUCER', { now: at + 86_400_000, requestKey })).toMatchObject({
      allowed: false, denial: 'request-expired', budget: { remaining: 1 },
    });
    expect(values.size).toBe(2);
  });


  it('reserves overlapping daily and monthly scopes without double-counting retries', () => {
    const config = loadConfig({
      NODE_ENV: 'test', AI_DAILY_REQUESTS: '3',
      AI_REQUEST_LIMITS: '{"organization":{"monthly":2},"department":{"daily":1}}',
    });
    const values = new Map<string, string>();
    const store = {
      getMeta: (name: string) => values.get(name),
      setMeta: (name: string, value: string) => { values.set(name, value); },
      transaction: <T>(work: () => T) => work(),
    };
    const at = Date.parse('2026-12-30T23:59:58Z');
    const requestKey = at + '.' + randomUUID();
    const scope = { stationId: 'site-one', departmentId: 'editorial', feature: 'QUESTIONS' };
    const first = createAiBudget(store, config.aiUsage);
    expect(first.take('producer', 'PRODUCER', { now: at, requestKey, scope }).allowed).toBe(true);
    expect(first.take('producer', 'PRODUCER', { now: at + 1, requestKey, scope })).toMatchObject({
      allowed: false, denial: 'request-repeated',
    });
    expect(first.take('editor', 'EDITOR', { now: at + 1, scope })).toMatchObject({
      allowed: false, denial: 'scope-exhausted', retryAt: '2026-12-31T00:00:00.000Z',
    });
    const refreshed = createAiBudget(store, config.aiUsage);
    expect(refreshed.take('editor', 'EDITOR', { now: at + 3000, scope }).allowed).toBe(true);
    expect(refreshed.take('third', 'EDITOR', {
      now: at + 4000, scope: { ...scope, departmentId: 'programmes' },
    })).toMatchObject({ allowed: false, denial: 'scope-exhausted', retryAt: '2027-01-01T00:00:00.000Z' });
    expect(refreshed.take('third', 'EDITOR', {
      now: Date.parse('2027-01-01T00:00:00Z'), scope,
    }).allowed).toBe(true);
  });

  it('rejects invalid shared limit settings without disclosing their values', () => {
    expect(() => loadConfig({
      NODE_ENV: 'test', AI_REQUEST_LIMITS: '{"department":{"monthly":-1},"hidden-diagnostic":true}',
    })).toThrow('AI_REQUEST_LIMITS must contain nonnegative daily or monthly request counts');
  });

  it('rejects a malformed override without exposing its input', () => {
    expect(() => loadConfig({ NODE_ENV: 'test', AI_DAILY_REQUESTS_BY_ROLE: '{"PRODUCER":-1}' })).toThrow(/AI_DAILY_REQUESTS_BY_ROLE/);
  });
});
